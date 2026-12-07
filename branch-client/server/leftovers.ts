import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { git, runProcess } from './process.ts'

export interface DirtyFile {
  path: string
  hash: string
}

export interface TaskLeftovers {
  before: string[]
  files: DirtyFile[]
  deliverable: string[]
}

export interface LeftoverTask {
  id: number
  ticketKey: string | null
  status: string
  outputDir: string | null
  repositoryId: number | null
  leftovers: TaskLeftovers | null
}

export type Owner =
  | { kind: 'residue'; task: LeftoverTask; evidence: string }
  | { kind: 'deliverable'; task: LeftoverTask }
  | { kind: 'open'; task: LeftoverTask }
  | { kind: 'unknown'; reason: string }

export interface Classified {
  file: DirtyFile
  owner: Owner
}

const SCAFFOLD_UNTRACKED = /^\?\? (recipes\/|docroot\/\.gitignore$|docroot\/sites\/default\/default\.(settings\.php|services\.yml)$)/
const MAX_FILES = 2_000
const DELETED = 'deleted'
const OPEN_STATUSES = new Set(['queued', 'running', 'waiting_user'])
const GENERATOR = /\b(composer\s+(install|update|require|remove)|drush\s+(cex|config:export|config-export|cohesion:|sitestudio:)|npm\s+(ci|install|run)|yarn\b|gulp\b|npx\b)/
const WINDOW_GRACE_MS = 2 * 60_000

export const isScaffold = (line: string) => SCAFFOLD_UNTRACKED.test(line)

const parsePorcelain = (raw: string) => {
  const entries = raw.split('\0')
  const paths: string[] = []
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]
    if (entry.length < 4) continue
    const code = entry.slice(0, 2)
    const path = entry.slice(3)
    if (code[0] === 'R' || code[0] === 'C') index++
    if (isScaffold(`${code} ${path}`)) continue
    paths.push(path)
  }
  return paths
}

export const snapshot = async (repoPath: string): Promise<DirtyFile[] | null> => {
  const status = await runProcess('git', ['-C', repoPath, 'status', '--porcelain=v1', '-z', '-uall'], { cwd: repoPath, timeoutMs: 30_000 })
  if (status.code !== 0) return null
  const paths = parsePorcelain(status.stdout)
  if (paths.length > MAX_FILES) return null
  const present = paths.filter((path) => existsSync(join(repoPath, path)) && statSync(join(repoPath, path)).isFile())
  const hashes = new Map<string, string>()
  for (let start = 0; start < present.length; start += 200) {
    const chunk = present.slice(start, start + 200)
    const hashed = await git(repoPath, ['hash-object', '--', ...chunk])
    if (!hashed.ok) return null
    hashed.output.split('\n').forEach((hash, index) => hashes.set(chunk[index], hash.trim()))
  }
  return paths.map((path) => ({ path, hash: hashes.get(path) ?? DELETED }))
}

export const changedDuring = (before: DirtyFile[], after: DirtyFile[]) => {
  const previous = new Map(before.map((file) => [file.path, file.hash]))
  return after.filter((file) => previous.get(file.path) !== file.hash)
}

export const relativePath = (repoPath: string, file: string) => {
  const prefix = repoPath.endsWith('/') ? repoPath : `${repoPath}/`
  return (file.startsWith(prefix) ? file.slice(prefix.length) : file).replace(/^\.\//, '')
}

export const mergeLeftovers = (
  previous: TaskLeftovers | null,
  run: { before: DirtyFile[]; changed: DirtyFile[]; deliverable: string[] },
): TaskLeftovers => {
  const files = new Map((previous?.files ?? []).map((file) => [file.path, file]))
  for (const file of run.changed) files.set(file.path, file)
  const before = new Set(previous?.before ?? run.before.map((file) => file.path))
  return {
    before: [...before],
    files: [...files.values()],
    deliverable: [...new Set([...(previous?.deliverable ?? []), ...run.deliverable])],
  }
}

export const isDeliverable = (leftovers: TaskLeftovers, path: string) =>
  leftovers.deliverable.some((item) => item === path || (item.endsWith('/') && path.startsWith(item)))

const runWindow = (task: LeftoverTask) => {
  if (!task.outputDir || !existsSync(task.outputDir)) return null
  const stream = join(task.outputDir, 'stream.jsonl')
  if (!existsSync(stream)) return null
  return { from: statSync(task.outputDir).birthtimeMs, to: statSync(stream).mtimeMs + WINDOW_GRACE_MS, stream }
}

interface StreamFacts {
  generator: string | null
  delivered: Set<string>
}

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const streamCache = new Map<string, { mtime: number; facts: StreamFacts }>()

export const readStream = (repoPath: string, path: string): StreamFacts => {
  const mtime = statSync(path).mtimeMs
  const cached = streamCache.get(path)
  if (cached && cached.mtime === mtime) return cached.facts
  const facts: StreamFacts = { generator: null, delivered: new Set() }
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue
    let event: { type?: string; structured_output?: { files_changed?: unknown }; message?: { content?: unknown } }
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    const changed = event.structured_output?.files_changed
    if (Array.isArray(changed)) {
      for (const file of changed) if (typeof file === 'string') facts.delivered.add(relativePath(repoPath, file.replace(/\s+\(.*\)$/, '').trim()))
    }
    const content = Array.isArray(event.message?.content) ? (event.message.content as Array<{ type?: string; name?: string; input?: Record<string, unknown> }>) : []
    for (const block of content) {
      if (block.type !== 'tool_use') continue
      const file = block.input?.file_path ?? block.input?.notebook_path
      if (block.name && EDIT_TOOLS.has(block.name) && typeof file === 'string') facts.delivered.add(relativePath(repoPath, file))
      const command = typeof block.input?.command === 'string' ? block.input.command.match(GENERATOR)?.[0] : undefined
      if (command && !facts.generator) facts.generator = command
    }
  }
  streamCache.set(path, { mtime, facts })
  return facts
}

const investigate = (repoPath: string, file: DirtyFile, tasks: LeftoverTask[]): Owner => {
  if (file.hash === DELETED) return { kind: 'unknown', reason: 'borrado, sin rastro de quién lo borró' }
  const mtime = statSync(join(repoPath, file.path)).mtimeMs
  for (const task of tasks) {
    const window = runWindow(task)
    if (!window || mtime < window.from || mtime > window.to) continue
    if (task.leftovers?.before.includes(file.path)) continue
    const facts = readStream(repoPath, window.stream)
    if (OPEN_STATUSES.has(task.status) && (facts.generator || facts.delivered.has(file.path))) return { kind: 'open', task }
    if (facts.delivered.has(file.path)) return { kind: 'deliverable', task }
    if (!facts.generator) continue
    return { kind: 'residue', task, evidence: `cambió durante la corrida de ${task.ticketKey ?? `la tarea ${task.id}`}, que corrió «${facts.generator}» en ese momento` }
  }
  return { kind: 'unknown', reason: 'ninguna corrida de agente lo explica' }
}

export const classify = (repoPath: string, files: DirtyFile[], tasks: LeftoverTask[]): Classified[] =>
  files.map((file) => {
    const recorded = tasks.filter((task) => task.leftovers?.files.some((item) => item.path === file.path))
    for (const task of recorded) {
      const entry = task.leftovers!.files.find((item) => item.path === file.path)!
      if (entry.hash !== file.hash) continue
      if (task.leftovers!.before.includes(file.path)) return { file, owner: { kind: 'unknown', reason: 'ya estaba sin commit antes de que el agente arrancara' } }
      if (OPEN_STATUSES.has(task.status)) return { file, owner: { kind: 'open', task } }
      if (isDeliverable(task.leftovers!, file.path)) return { file, owner: { kind: 'deliverable', task } }
      return { file, owner: { kind: 'residue', task, evidence: `lo dejó la corrida de ${task.ticketKey ?? `la tarea ${task.id}`}` } }
    }
    if (recorded.length) return { file, owner: { kind: 'unknown', reason: 'lo cambiaron después de que el agente terminó' } }
    return { file, owner: investigate(repoPath, file, tasks) }
  })

export const describeOwner = ({ file, owner }: Classified) => {
  if (owner.kind === 'open') return `${file.path}: trabajo en curso de ${owner.task.ticketKey ?? `la tarea ${owner.task.id}`}`
  if (owner.kind === 'deliverable') return `${file.path}: entrega de ${owner.task.ticketKey ?? `la tarea ${owner.task.id}`}, pendiente de tu revisión`
  if (owner.kind === 'residue') return `${file.path}: resto de ${owner.task.ticketKey ?? `la tarea ${owner.task.id}`}`
  return `${file.path}: no sé de quién es (${owner.reason}); lo trato como tuyo`
}

export const stashLabel = (task: LeftoverTask) => `branch-manager: restos de ${task.ticketKey ?? `TAREA-${task.id}`} (tarea ${task.id})`

export const stashFiles = async (repoPath: string, label: string, paths: string[]) => {
  const result = await git(repoPath, ['stash', 'push', '--include-untracked', '-m', label, '--', ...paths])
  return { ok: result.ok, detail: (result.stderr || result.output).slice(0, 300) }
}
