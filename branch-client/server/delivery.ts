import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { eq } from 'drizzle-orm'
import type { Delivery, DeliveryPlan, DeliveryPull, DeliveryRole, DeliveryTarget } from '../src/types/delivery.ts'
import { reviewTarget } from '../src/utils/review.ts'
import type { Db } from './db/client.ts'
import { agentMessages, agentTasks, ingestState, repositories, reviews, tickets } from './db/schema.ts'
import { type Hosting, hostingFor, type HostingSettings } from './delivery-hosting.ts'
import { HttpError } from './http.ts'
import { relativePath, snapshot } from './leftovers.ts'
import { runProcess } from './process.ts'

export interface DeliveryConfig extends HostingSettings {
  runsDir: string
  requestReview: (ticketKey: string) => Promise<number>
  isCloudPortal: (repository: RepositoryRow) => Promise<boolean>
  hosting?: (repoPath: string) => Promise<Hosting>
  pollMs?: number
}

type TaskRow = typeof agentTasks.$inferSelect
type RepositoryRow = typeof repositories.$inferSelect
type Stored = Delivery & { reviewedHead?: string }

interface Change {
  sha?: string
  base: string
  tree: string
  label: string
  files: string[]
  message: string
  author?: { name: string; email: string; date: string }
}

interface Target extends DeliveryTarget {
  startRef: string
  startSha: string
  localSha: string | null
}

interface Inspection {
  plan: DeliveryPlan
  task: TaskRow
  repository: RepositoryRow
  hosting: Hosting
  changes: Change[]
  targets: Target[]
}

const STATE_PREFIX = 'delivery:'
const JIRA_BROWSE = 'https://esinergia.atlassian.net/browse/'
const FETCH_TIMEOUT_MS = 120_000
const PUSH_TIMEOUT_MS = 180_000
const COMMIT_TIMEOUT_MS = 300_000
const POLL_MS = 15_000
const CLAUDE_FILE = /(^|\/)(CLAUDE(\.local)?\.md|AGENTS\.md|\.mcp\.json|\.claude-kit-version)$|(^|\/)\.claude\//
const ENV_FILE = /(^|\/)\.env(\.[\w.-]+)?$|\.env$/
const COMPOSER = /^composer\.(json|lock)$/
const SIGNATURE = /co-authored-by|generated with|claude|anthropic/i
const CO_AUTHOR = /^co-authored-by:.*$/gim
const DEPLOY_RULES: Array<[RegExp, string]> = [
  [/^composer\.lock$/, 'composer install'],
  [/\.(install|post_update\.php|deploy\.php)$/, 'drush updatedb'],
  [/(^|\/)config\/[^/]+\/.+\.yml$/, 'drush config:import (revisar config:status)'],
  [/(cohesion|sitestudio|site_studio)/i, 'Site Studio: sitestudio:package:import y cohesion:rebuild'],
]
const ROLE_LABEL: Record<DeliveryRole, string> = { test: 'TEST', dev: 'DEV', stg: 'STAGING' }

const nowIso = () => new Date().toISOString()
const lines = (text: string) => text.split('\n').map((line) => line.trim()).filter(Boolean)

const run = async (repo: string, args: string[], env?: NodeJS.ProcessEnv, timeoutMs = 60_000) => {
  const result = await runProcess('git', ['-C', repo, ...args], { cwd: repo, timeoutMs, env: { GIT_TERMINAL_PROMPT: '0', ...env } })
  return { ok: result.code === 0, code: result.code, out: result.stdout.trim(), err: result.stderr.trim() }
}

const must = async (repo: string, args: string[], env?: NodeJS.ProcessEnv, timeoutMs?: number) => {
  const result = await run(repo, args, env, timeoutMs)
  if (!result.ok) throw new HttpError(409, `git ${args[0]} falló: ${(result.err || result.out).slice(0, 300)}`)
  return result.out
}

const commitOf = async (repo: string, ref: string) => {
  const result = await run(repo, ['rev-parse', '-q', '--verify', `${ref}^{commit}`])
  return result.ok ? result.out : null
}

const workPattern = (key: string) => new RegExp(`^(feature|bugfix|hotfix|update)/${key}$`, 'i')

export const pushable = (branch: string, key: string) => new RegExp(`^(feature|bugfix|hotfix|update)/${key}(-dev|-stg)?$`, 'i').test(branch)

const commitChanges = async (repo: string, range: string): Promise<Change[]> => {
  const changes: Change[] = []
  for (const sha of lines(await must(repo, ['log', '--no-merges', '--reverse', '--format=%H', range]))) {
    const [name, email, date, subject] = (await must(repo, ['log', '-1', '--format=%an%x00%ae%x00%aI%x00%s', sha])).split('\0')
    changes.push({
      sha,
      base: `${sha}^`,
      tree: sha,
      label: `${sha.slice(0, 8)} ${subject}`,
      files: lines(await must(repo, ['diff-tree', '--no-commit-id', '--name-only', '-r', sha])),
      message: await must(repo, ['log', '-1', '--format=%B', sha]),
      author: { name, email, date },
    })
  }
  return changes
}

const virtualTree = async (repo: string, files: string[]) => {
  const dir = mkdtempSync(join(tmpdir(), 'bm-entrega-'))
  const env = { GIT_INDEX_FILE: join(dir, 'index') }
  try {
    await must(repo, ['read-tree', 'HEAD'], env)
    for (const file of files) {
      const full = join(repo, file)
      if (!existsSync(full)) {
        await must(repo, ['update-index', '--force-remove', '--', file], env)
        continue
      }
      const blob = await must(repo, ['hash-object', '-w', '--', file])
      const mode = lstatSync(full).mode & 0o111 ? '100755' : '100644'
      await must(repo, ['update-index', '--add', '--cacheinfo', `${mode},${blob},${file}`], env)
    }
    return await must(repo, ['write-tree'], env)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const cherryMessage = (change: Change) =>
  `${change.message.replace(CO_AUTHOR, '').replace(/\n{3,}/g, '\n\n').trim()}\n\n(cherry picked from commit ${change.sha})\n`

interface Applied {
  ok: boolean
  tree: string
  commit: string | null
  outcome: string
  count: number
}

const apply = async (repo: string, startRef: string, changes: Change[], writeDir?: string): Promise<Applied> => {
  let tree = await must(repo, ['rev-parse', `${startRef}^{tree}`])
  let commit = writeDir ? await commitOf(repo, startRef) : null
  let count = 0
  for (const change of changes) {
    const merged = await run(repo, ['merge-tree', '--write-tree', '--name-only', '--no-messages', `--merge-base=${change.base}`, tree, change.tree])
    if (merged.code !== 0 && merged.code !== 1) return { ok: false, tree, commit, count, outcome: `no pude simular ${change.label}: ${merged.err.slice(0, 200)}` }
    const [next, ...conflicts] = lines(merged.out)
    if (merged.code === 1) return { ok: false, tree, commit, count, outcome: `conflicto al llevar ${change.label} en ${conflicts.join(', ') || 'archivos sin nombre'}` }
    if (next === tree) continue
    if (writeDir && !change.sha) return { ok: false, tree, commit, count, outcome: `${change.label} no es un commit` }
    if (writeDir && change.sha && change.author) {
      const file = join(writeDir, `mensaje-${change.sha.slice(0, 8)}.txt`)
      writeFileSync(file, cherryMessage(change))
      commit = await must(repo, ['commit-tree', next, '-p', commit!, '-F', file], {
        GIT_AUTHOR_NAME: change.author.name,
        GIT_AUTHOR_EMAIL: change.author.email,
        GIT_AUTHOR_DATE: change.author.date,
      })
    }
    tree = next
    count++
  }
  return { ok: true, tree, commit, count, outcome: count ? `entra limpio (${count} commit${count === 1 ? '' : 's'})` : 'ya tiene todos los commits del ticket' }
}

const pendingIn = async (repo: string, startRef: string, production: string, head: string, changes: Change[]) => {
  const equivalent = new Set(
    lines((await run(repo, ['cherry', startRef, head, production])).out)
      .filter((line) => line.startsWith('-'))
      .map((line) => line.slice(2)),
  )
  const picked = (await run(repo, ['log', '--format=%B', '--grep=cherry picked from commit', `${production}..${startRef}`])).out
  return changes.filter((change) => !change.sha || (!equivalent.has(change.sha) && !picked.includes(`cherry picked from commit ${change.sha}`)))
}

const foreignCommits = async (repo: string, tip: string, work: string, destination: string) =>
  lines((await run(repo, ['cherry', work, tip, destination])).out).filter((line) => line.startsWith('+')).length

const mixedLineage = async (repo: string, range: string, family: string, familyBase: string) => {
  if (!(await commitOf(repo, family))) return 0
  const own = new Set(lines(await must(repo, ['rev-list', range])))
  return lines(await must(repo, ['rev-list', `${familyBase}..${family}`])).filter((sha) => own.has(sha)).length
}

const predictDeploy = (files: string[]) => {
  const commands = new Set<string>()
  for (const file of files) for (const [pattern, command] of DEPLOY_RULES) if (pattern.test(file)) commands.add(command)
  return [...commands, 'drush cr']
}

const readDeployNotes = (task: TaskRow) => {
  const stream = task.outputDir ? join(task.outputDir, 'stream.jsonl') : ''
  if (!stream || !existsSync(stream)) return ''
  for (const line of readFileSync(stream, 'utf8').split('\n').reverse()) {
    if (!line.includes('structured_output')) continue
    try {
      const event = JSON.parse(line) as { structured_output?: { deploy_notes?: string; commit_message?: string } }
      if (event.structured_output) return event.structured_output.deploy_notes ?? ''
    } catch {
      continue
    }
  }
  return ''
}

const validateMessage = (message: string, key: string) => {
  const subject = message.trim().split('\n')[0] ?? ''
  if (!subject || subject.length > 120) return 'La primera línea del mensaje del commit debe tener entre 1 y 120 caracteres.'
  if (!message.toUpperCase().includes(key.toUpperCase())) return `El mensaje del commit debe llevar la clave ${key}.`
  if (SIGNATURE.test(message)) return 'El mensaje del commit no puede llevar firma ni mención de una IA.'
  return null
}

export const createDelivery = (db: Db, config: DeliveryConfig) => {
  const busy = new Set<number>()
  let timer: NodeJS.Timeout | undefined

  const load = (taskId: number): Stored | undefined => {
    const raw = db.select().from(ingestState).where(eq(ingestState.key, `${STATE_PREFIX}${taskId}`)).get()?.value
    if (!raw) return undefined
    try {
      return JSON.parse(raw) as Stored
    } catch {
      return undefined
    }
  }

  const save = (state: Stored) => {
    const value = JSON.stringify({ ...state, updatedAt: nowIso() })
    db.insert(ingestState).values({ key: `${STATE_PREFIX}${state.taskId}`, value }).onConflictDoUpdate({ target: ingestState.key, set: { value } }).run()
  }

  const say = (task: TaskRow, body: string, kind: 'text' | 'handoff' = 'handoff') =>
    db.insert(agentMessages).values({ taskId: task.id, agentId: task.agentId, role: 'agent', kind, body, createdAt: nowIso() }).run()

  const hostingOf = (repository: RepositoryRow) => (config.hosting ?? ((path: string) => hostingFor(path, config)))(repository.path)

  const updateCard = (task: TaskRow, repository: RepositoryRow, branches: Partial<Record<'work' | DeliveryRole, string>>) => {
    const key = task.ticketKey!
    const existing = db.select().from(tickets).where(eq(tickets.key, key)).get()
    if (existing) {
      db.update(tickets)
        .set({ repositoryId: existing.repositoryId ?? repository.id, branches: { ...(existing.branches ?? {}), ...branches } })
        .where(eq(tickets.key, key))
        .run()
      return
    }
    const now = nowIso()
    db.insert(tickets).values({ key, summary: task.title, created: now, updated: now, addedAt: now, repositoryId: repository.id, branches }).run()
  }

  const workDir = (key: string) => {
    const dir = join(config.runsDir, key, nowIso().replace(/[:.]/g, '-'))
    mkdirSync(dir, { recursive: true })
    return dir
  }

  const resolveTarget = async (
    repo: string,
    refs: string[],
    work: string,
    base: Omit<DeliveryTarget, 'start' | 'exists' | 'push' | 'ok' | 'outcome'>,
    canPush: boolean,
  ): Promise<Target> => {
    const local = await commitOf(repo, `refs/heads/${base.branch}`)
    const remote = await commitOf(repo, `refs/remotes/origin/${base.branch}`)
    const destination = `origin/${base.destination}`
    const destinationSha = await commitOf(repo, destination)
    const target = (fields: Partial<Target>): Target => ({
      ...base,
      start: destination,
      startRef: destination,
      startSha: destinationSha ?? '',
      localSha: local,
      exists: 'no',
      push: canPush && base.role !== 'test',
      ok: true,
      outcome: '',
      ...fields,
    })
    const clash = refs.find((name) => name.toLowerCase() === base.branch.toLowerCase() && name !== base.branch)
    if (clash) return target({ ok: false, outcome: `ya existe ${clash}, que solo cambia en mayúsculas: en macOS chocan. Resuélvelo tú.` })
    if (!destinationSha) return target({ ok: false, outcome: `no existe ${destination}` })
    if (base.role === 'test') {
      if (!local) return target({})
      const forkedAt = await must(repo, ['merge-base', local, destination])
      if (forkedAt !== destinationSha || (await foreignCommits(repo, local, work, destination))) {
        return target({
          exists: 'local',
          ok: false,
          outcome: `la ${base.branch} que ya existe está cortada de una versión vieja de ${base.destination} o trae commits ajenos. Bórrala tú (git branch -D ${base.branch}) y vuelve a entregar.`,
        })
      }
      return target({ start: base.branch, startRef: `refs/heads/${base.branch}`, startSha: local, exists: 'local' })
    }
    if (local && remote && local !== remote && !(await run(repo, ['merge-base', '--is-ancestor', local, remote])).ok) {
      return target({ exists: 'remote', ok: false, outcome: `${base.branch} local y origin/${base.branch} difieren. Resuélvelo tú.` })
    }
    const tip = remote ?? local
    if (!tip) return target({})
    const ref = remote ? `refs/remotes/origin/${base.branch}` : `refs/heads/${base.branch}`
    if (await foreignCommits(repo, tip, work, destination)) {
      return target({ startRef: ref, startSha: tip, exists: remote ? 'remote' : 'local', ok: false, outcome: `${base.branch} ya existe y trae commits que no son de ${work}. Resuélvelo tú.` })
    }
    return target({ start: remote ? `origin/${base.branch}` : base.branch, startRef: ref, startSha: tip, exists: remote ? 'remote' : 'local' })
  }

  const inspect = async (taskId: number, mode: 'deliver' | 'promote', message?: string): Promise<Inspection> => {
    const task = db.select().from(agentTasks).where(eq(agentTasks.id, taskId)).get()
    if (!task) throw new HttpError(404, 'La tarea no existe.')
    if (task.status !== 'done' || task.kind !== 'code') throw new HttpError(409, 'Solo se entregan tareas de código terminadas.')
    if (!task.ticketKey) throw new HttpError(409, 'La tarea no tiene ticket de Jira: no hay card ni pr-review que asociar.')
    if (!task.repositoryId) throw new HttpError(409, 'La tarea no tiene portal.')
    const repository = db.select().from(repositories).where(eq(repositories.id, task.repositoryId)).get()
    if (!repository) throw new HttpError(409, 'El portal de la tarea ya no existe.')
    const repo = repository.path
    const key = task.ticketKey
    const blockers: string[] = []
    const warnings: string[] = []
    const card = db.select().from(tickets).where(eq(tickets.key, key)).get()
    const work = card?.branches?.work ?? task.branch ?? ''

    if (await config.isCloudPortal(repository)) blockers.push(`${repository.name} trabaja con ia-dev: la nube promueve con ia-cierre. Aquí no se entrega.`)
    if (!workPattern(key).test(work)) blockers.push(`La rama de trabajo «${work || 'sin rama'}» no tiene la forma feature|bugfix|hotfix|update/${key}.`)
    const fetched = await run(repo, ['fetch', 'origin'], undefined, FETCH_TIMEOUT_MS)
    if (!fetched.ok) warnings.push(`No pude actualizar origin (${fetched.err.slice(0, 120)}); uso lo último que tenía.`)
    const production = `origin/${repository.productionBranch}`
    const head = (await commitOf(repo, `refs/heads/${work}`)) ?? ''
    if (!head) blockers.push(`No existe la rama ${work} en local.`)

    const open = db
      .select()
      .from(agentTasks)
      .all()
      .filter((row) => row.repositoryId === repository.id && row.id !== task.id && (row.status === 'running' || row.status === 'waiting_user'))
    if (mode === 'deliver' && open.length) blockers.push(`Hay una tarea abierta en ${repository.name} (${open.map((row) => row.ticketKey ?? row.id).join(', ')}): espera a que termine.`)

    let files: string[] = []
    let hashes: string[] = []
    if (mode === 'deliver' && head) {
      const current = (await run(repo, ['symbolic-ref', '--short', '-q', 'HEAD'])).out
      if (current !== work) blockers.push(`${repository.name} está en «${current || 'HEAD suelto'}», no en ${work}.`)
      if (!(await run(repo, ['diff', '--cached', '--quiet'])).ok) blockers.push(`${repository.name} tiene cambios en el índice (git add): no mezclo un commit con lo que no es de la entrega.`)
      const dirty = await snapshot(repo)
      if (!dirty) blockers.push(`No pude leer los cambios sin commit de ${repository.name}.`)
      const listed = task.leftovers?.deliverable ?? []
      const inside = listed.map((item) => relativePath(repo, item.trim())).filter((item) => item && !isAbsolute(item) && !item.startsWith('..'))
      const outside = listed.filter((item) => isAbsolute(relativePath(repo, item.trim())))
      if (outside.length) warnings.push(`Fuera del repositorio, no entra: ${outside.join(', ')}`)
      const belongs = (path: string) => inside.some((item) => item === path || (item.endsWith('/') && path.startsWith(item)))
      const delivered = (dirty ?? []).filter((file) => belongs(file.path))
      const others = (dirty ?? []).filter((file) => !belongs(file.path)).map((file) => file.path)
      if (others.length) warnings.push(`Quedan sin commit porque no son de la entrega: ${others.join(', ')}`)
      files = delivered.map((file) => file.path)
      hashes = delivered.map((file) => `${file.path}:${file.hash}`)
      const forbidden = files.filter((file) => CLAUDE_FILE.test(file) || ENV_FILE.test(file))
      if (forbidden.length) blockers.push(`No entran en un commit (configuración de Claude o .env): ${forbidden.join(', ')}`)
      const messageProblem = validateMessage(message ?? '', key)
      if (files.length && message !== undefined && messageProblem) blockers.push(messageProblem)
    }

    const changes = head ? await commitChanges(repo, `${production}..${head}`) : []
    if (files.length && head) {
      const tree = await virtualTree(repo, files)
      changes.push({ base: head, tree, label: 'commit nuevo de la entrega', files, message: '' })
    }
    if (head && !changes.length) blockers.push(`No hay nada que entregar: ${work} no tiene cambios frente a ${production}.`)

    if (head) {
      const range = `${production}..${head}`
      for (const family of [repository.developmentBranch, repository.baseBranch]) {
        if (family === repository.productionBranch) continue
        const mixed = await mixedLineage(repo, range, `origin/${family}`, production)
        if (mixed) blockers.push(`${work} trae ${mixed} commit(s) de ${family}: la regla de linaje no deja entregarla.`)
      }
    }

    const hosting = await hostingOf(repository)
    if (!hosting.canPush) warnings.push(`${hosting.label}: Branch Manager no sube ramas ni abre PR aquí; las -dev y -stg quedan en local.`)
    const testTarget = reviewTarget({ work, test: card?.branches?.test, testBase: card?.branches?.testBase }, repository.productionBranch)
    if (testTarget.branch !== `${work}-test`) blockers.push(`La card usa una -test especial (${testTarget.branch}): esta entrega se hace a mano.`)
    const bases: Array<Omit<DeliveryTarget, 'start' | 'exists' | 'push' | 'ok' | 'outcome'>> = [
      { role: 'test', branch: `${work}-test`, destination: testTarget.base },
      { role: 'dev', branch: `${work}-dev`, destination: repository.developmentBranch },
    ]
    if (![repository.developmentBranch, repository.productionBranch].includes(repository.baseBranch)) {
      bases.push({ role: 'stg', branch: `${work}-stg`, destination: repository.baseBranch })
    }
    const refs = lines((await run(repo, ['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads'])).out).concat(
      lines((await run(repo, ['for-each-ref', '--format=%(refname:lstrip=3)', 'refs/remotes/origin'])).out),
    )
    const composer = changes.some((change) => change.files.some((file) => COMPOSER.test(file)))
    const targets: Target[] = []
    for (const base of bases) {
      const target = await resolveTarget(repo, refs, head || work, base, hosting.canPush)
      if (target.ok && head) {
        if (target.role !== 'test' && composer) {
          target.ok = false
          target.outcome = `composer: el lock no se lleva con cherry-pick; se regenera sobre el de ${target.destination} (skill promover-nube).`
        } else {
          const pending = await pendingIn(repo, target.startRef, production, head, changes)
          const applied = await apply(repo, target.startRef, pending)
          target.ok = applied.ok
          target.outcome = applied.outcome
          if (!applied.ok && target.exists !== 'no') {
            const subjects = new Set(lines((await run(repo, ['log', '--format=%s', `${production}..${target.startRef}`])).out))
            const twins = pending.filter((change) => change.sha && subjects.has(change.label.slice(9))).map((change) => change.sha!.slice(0, 8))
            if (twins.length) target.outcome += ` · ${target.branch} ya tiene ${twins.join(', ')} con el mismo asunto y otro contenido (cherry-pick resuelto a mano)`
          }
          if (applied.ok && target.role !== 'test' && target.exists !== 'no') {
            const forkedAt = await must(repo, ['merge-base', `origin/${target.destination}`, target.startRef])
            const check = await run(repo, ['merge-tree', '--write-tree', '--name-only', '--no-messages', `--merge-base=${forkedAt}`, `origin/${target.destination}`, applied.tree])
            if (check.code !== 0) {
              target.ok = false
              target.outcome = `la ${target.branch} existente no entra limpia en ${target.destination} (¿PR anterior con squash?). Resuélvelo tú.`
            }
          }
        }
      }
      if (target.push) {
        const checks = await hosting.recentChecks(target.destination).catch(() => undefined)
        if (checks === undefined) warnings.push(`No pude leer el CI de los PR hacia ${target.destination}.`)
        if (checks?.failing.length) {
          target.ci = `el último PR hacia ${target.destination} con checks (#${checks.pull}) salió en rojo en ${checks.failing.join(', ')}`
          warnings.push(`${target.ci}: si el PR de ${target.branch} sale igual, no es del ticket.`)
        }
      }
      if (target.ok && target.push && target.exists !== 'no') {
        const pull = await hosting.openPull(target.branch, target.destination).catch(() => undefined)
        if (pull) target.outcome += ` · PR #${pull.number} abierto: se actualiza`
        if (pull === undefined) warnings.push(`No pude consultar los PR de ${target.branch}.`)
      }
      targets.push(target)
    }
    const test = targets.find((target) => target.role === 'test')
    if (mode === 'deliver' && test && !test.ok) blockers.push(`-test: ${test.outcome}`)

    const allFiles = [...new Set(changes.flatMap((change) => change.files))]
    const plan: DeliveryPlan = {
      taskId: task.id,
      ticketKey: key,
      repositoryId: repository.id,
      portal: repository.name,
      workBranch: work,
      head,
      hosting: hosting.label,
      canPush: hosting.canPush,
      files,
      message: message ?? `fix(${key}): ${task.title}`.slice(0, 120),
      commits: changes.filter((change) => change.sha).map((change) => change.label),
      targets: targets.map(({ role, branch, destination, start, exists, push, ok, outcome, ci }) => ({ role, branch, destination, start, exists, push, ok, outcome, ...(ci && { ci }) })),
      deploy: predictDeploy(allFiles),
      blockers,
      warnings,
      hash: createHash('sha256')
        .update(JSON.stringify({ head, hashes, commits: changes.map((change) => change.sha ?? change.tree), targets: targets.map((target) => [target.role, target.startSha, target.ok]) }))
        .digest('hex')
        .slice(0, 16),
      createdAt: nowIso(),
    }
    return { plan, task, repository, hosting, changes, targets }
  }

  const exclusive = async <T>(repositoryId: number, work: () => Promise<T>) => {
    if (busy.has(repositoryId)) throw new HttpError(409, 'Ya hay una entrega en curso en este portal.')
    busy.add(repositoryId)
    try {
      return await work()
    } finally {
      busy.delete(repositoryId)
    }
  }

  const push = async (repo: string, branch: string, key: string) => {
    if (!pushable(branch, key)) throw new HttpError(409, `No subo ${branch}: solo la rama del ticket y sus -dev y -stg.`)
    const pushed = await run(repo, ['push', '--porcelain', 'origin', `refs/heads/${branch}:refs/heads/${branch}`], undefined, PUSH_TIMEOUT_MS)
    if (!pushed.ok) throw new HttpError(409, `No pude subir ${branch}: ${(pushed.err || pushed.out).slice(0, 300)}`)
  }

  const setRef = (repo: string, branch: string, next: string, previous: string | null, key: string) =>
    must(repo, ['update-ref', '-m', `branch-manager: entrega ${key}`, `refs/heads/${branch}`, next, previous ?? ''])

  const plan = async (taskId: number) => {
    const current = load(taskId)
    if (current?.stage === 'reviewing') throw new HttpError(409, 'pr-review sigue en curso para esta entrega.')
    const task = db.select().from(agentTasks).where(eq(agentTasks.id, taskId)).get()
    return exclusive(task?.repositoryId ?? -taskId, async () => {
      const { plan: fresh } = await inspect(taskId, 'deliver')
      save({ taskId, ticketKey: fresh.ticketKey, stage: 'planned', plan: fresh, pulls: [], branches: {}, updatedAt: nowIso() })
      return fresh
    })
  }

  const confirm = async (taskId: number, hash: string, message: string) => {
    const stored = load(taskId)
    if (!stored || stored.stage !== 'planned') throw new HttpError(409, 'Prepara la entrega antes de confirmarla.')
    return exclusive(stored.plan.repositoryId, async () => {
      const inspection = await inspect(taskId, 'deliver', message)
      const { plan: fresh, task, repository, hosting } = inspection
      if (fresh.hash !== hash) throw new HttpError(409, 'El repositorio cambió desde la vista previa. Prepara la entrega de nuevo.')
      if (fresh.blockers.length) throw new HttpError(409, fresh.blockers.join('\n'))
      const repo = repository.path
      const key = fresh.ticketKey
      const dir = workDir(key)
      const done: string[] = []
      try {
        if (fresh.files.length) {
          await must(repo, ['add', '--', ...fresh.files])
          const staged = (await must(repo, ['diff', '--cached', '--name-only', '-z'])).split('\0').filter(Boolean).sort()
          if (JSON.stringify(staged) !== JSON.stringify([...fresh.files].sort())) {
            throw new HttpError(409, `El índice quedó distinto a la entrega (${staged.join(', ')}). Revísalo con git status antes de seguir.`)
          }
          const file = join(dir, 'mensaje-commit.txt')
          writeFileSync(file, `${message.trim()}\n`)
          await must(repo, ['commit', '-q', '-F', file], undefined, COMMIT_TIMEOUT_MS)
          done.push(`commit ${(await commitOf(repo, 'HEAD'))?.slice(0, 8)} en ${fresh.workBranch}`)
          const after = (await run(repo, ['status', '--porcelain', '--', ...fresh.files])).out
          if (after) done.push(`ojo: el hook del commit dejó cambios sin commit en ${lines(after).join(', ')}`)
        }
        const head = (await commitOf(repo, `refs/heads/${fresh.workBranch}`))!
        if (hosting.canPush) {
          await push(repo, fresh.workBranch, key)
          done.push(`push de ${fresh.workBranch}`)
        }
        const changes = await commitChanges(repo, `origin/${repository.productionBranch}..${head}`)
        const test = inspection.targets.find((target) => target.role === 'test')!
        const production = `origin/${repository.productionBranch}`
        const applied = await apply(repo, test.startRef, await pendingIn(repo, test.startRef, production, head, changes), dir)
        if (!applied.ok || !applied.commit) throw new HttpError(409, `No pude armar ${test.branch}: ${applied.outcome}`)
        if (!applied.count && !test.localSha) throw new HttpError(409, `${fresh.workBranch} no trae nada nuevo frente a ${test.destination}.`)
        if (applied.commit !== test.localSha) await setRef(repo, test.branch, applied.commit, test.localSha, key)
        done.push(`${test.branch} en local (${applied.outcome})`)
        updateCard(task, repository, { work: fresh.workBranch, test: test.branch })
        const reviewId = await config.requestReview(key)
        save({
          taskId,
          ticketKey: key,
          stage: 'reviewing',
          plan: fresh,
          title: fresh.files.length ? message.trim().split('\n')[0] : (changes.at(-1)?.label.slice(9) ?? key),
          reviewId,
          reviewedHead: head,
          pulls: [],
          branches: { test: test.branch },
          updatedAt: nowIso(),
        })
        say(task, `Entrega de ${key}: ${done.join(' · ')}. Corre pr-review sobre ${test.branch}; cuando apruebe y quede certificada te aviso para crear las -dev y -stg.`)
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'error desconocido'
        say(task, `La entrega de ${key} se detuvo${done.length ? ` después de: ${done.join(' · ')}` : ''}. ${reason}`)
        throw error
      }
    })
  }

  const slackLine = (role: DeliveryRole, pull: DeliveryPull) => `Hola, buen día @<revisor> por fa validar este PR a ${ROLE_LABEL[role]} ${pull.url}`

  const promote = async (taskId: number) => {
    const stored = load(taskId)
    if (!stored || stored.stage !== 'ready') throw new HttpError(409, 'Solo se promueve una entrega con pr-review aprobado y certificado.')
    return exclusive(stored.plan.repositoryId, async () => {
      const { task, repository, hosting, targets, plan: fresh } = await inspect(taskId, 'promote')
      const repo = repository.path
      const key = stored.ticketKey
      if (fresh.head !== stored.reviewedHead) {
        throw new HttpError(409, `${fresh.workBranch} cambió después de pr-review (${stored.reviewedHead?.slice(0, 8)} → ${fresh.head.slice(0, 8)}). Entrega de nuevo.`)
      }
      if (fresh.blockers.length) throw new HttpError(409, fresh.blockers.join('\n'))
      const review = stored.reviewId ? db.select().from(reviews).where(eq(reviews.id, stored.reviewId)).get() : undefined
      const changes = await commitChanges(repo, `origin/${repository.productionBranch}..${fresh.head}`)
      const dir = workDir(key)
      const notes = readDeployNotes(task)
      const pulls: DeliveryPull[] = []
      const report: string[] = []
      const branches: Partial<Record<DeliveryRole, string>> = { ...stored.branches }
      for (const target of targets.filter((item) => item.role !== 'test')) {
        const label = ROLE_LABEL[target.role]
        if (!target.ok) {
          report.push(`${label}: no la armé. ${target.outcome}`)
          continue
        }
        try {
          const applied = await apply(repo, target.startRef, await pendingIn(repo, target.startRef, `origin/${repository.productionBranch}`, fresh.head, changes), dir)
          if (!applied.ok || !applied.commit) throw new HttpError(409, applied.outcome)
          if (target.role === 'stg') {
            const mixed = await mixedLineage(repo, `origin/${target.destination}..${applied.commit}`, `origin/${repository.developmentBranch}`, `origin/${target.destination}`)
            if (mixed) throw new HttpError(409, `${target.branch} traería ${mixed} commit(s) de ${repository.developmentBranch} (regla de linaje).`)
          }
          if (applied.commit !== target.localSha) await setRef(repo, target.branch, applied.commit, target.localSha, key)
          branches[target.role] = target.branch
          if (!target.push) {
            report.push(`${label}: ${target.branch} lista en local (${applied.outcome}), sin push. Quien la suba: git push origin refs/heads/${target.branch}:refs/heads/${target.branch}`)
            continue
          }
          await push(repo, target.branch, key)
          const pending = Number(await must(repo, ['rev-list', '--count', `origin/${target.destination}..refs/heads/${target.branch}`]))
          const existing = await hosting.openPull(target.branch, target.destination)
          if (existing) {
            pulls.push({ role: target.role, ...existing, created: false })
            report.push(`${label}: ${target.branch} subida (${applied.outcome}); PR #${existing.number} ya estaba abierto: ${existing.url}`)
            continue
          }
          if (!pending) {
            report.push(`${label}: ${target.branch} ya está en ${target.destination}; no hace falta PR.`)
            continue
          }
          const body = [
            `Ticket: ${JIRA_BROWSE}${key}`,
            `Rama de trabajo: ${fresh.workBranch} (último commit ${fresh.head.slice(0, 8)})`,
            '',
            'Commits:',
            ...changes.map((change) => `- ${change.label}`),
            '',
            ...(target.ci ? [`CI heredado: ${target.ci}; no es del ticket.`, ''] : []),
            `🧪 pr-review: ${review?.decision ?? 'sin decisión'} · ${review?.certified ? 'certificada' : 'sin certificar'}${review?.iteration ? ` · iteración ${review.iteration}` : ''}`,
            '',
            'Despliegue (predicción por archivos):',
            ...fresh.deploy.map((command) => `- ${command}`),
            ...(notes ? ['', 'Notas de despliegue:', notes] : []),
          ].join('\n')
          const created = await hosting.createPull({ source: target.branch, destination: target.destination, title: stored.title ?? key, body, workDir: dir })
          pulls.push({ role: target.role, ...created, created: true })
          report.push(`${label}: PR #${created.number} ${target.branch} → ${target.destination}: ${created.url}`)
        } catch (error) {
          report.push(`${label}: se detuvo. ${error instanceof Error ? error.message : 'error desconocido'}`)
        }
      }
      updateCard(task, repository, branches)
      const complete = targets.filter((target) => target.role !== 'test').every((target) => branches[target.role])
      const slack = pulls.map((pull) => slackLine(pull.role, pull))
      const note = [
        ...report,
        ...(slack.length ? ['', 'Para Slack (primero DEV; el de STAGING después de enviar el de DEV):', ...slack.map((line) => `«${line}»`)] : []),
        '',
        'Cuando el PR a staging quede mezclado, falta la nota interna de ramas en Jira.',
      ].join('\n')
      save({ ...stored, stage: complete ? 'promoted' : 'partial', pulls, branches, note, updatedAt: nowIso() })
      say(task, `Entrega de ${key}:\n${note}`)
      return note
    })
  }

  const states = () =>
    db
      .select()
      .from(ingestState)
      .all()
      .filter((row) => row.key.startsWith(STATE_PREFIX))
      .map((row) => {
        try {
          return JSON.parse(row.value) as Stored
        } catch {
          return null
        }
      })
      .filter((state): state is Stored => state !== null)

  const tick = () => {
    for (const state of states().filter((item) => item.stage === 'reviewing' && item.reviewId)) {
      const review = db.select().from(reviews).where(eq(reviews.id, state.reviewId!)).get()
      const task = db.select().from(agentTasks).where(eq(agentTasks.id, state.taskId)).get()
      if (!review || !task || review.status === 'queued' || review.status === 'running') continue
      const approved = review.status === 'done' && Boolean(review.decision?.startsWith('APROBADO')) && Boolean(review.certified)
      const detail = review.status === 'failed' ? `pr-review falló: ${review.error ?? 'sin detalle'}` : `pr-review: ${review.decision ?? 'sin decisión'}${review.certified ? ' · certificada' : ' · sin certificar'}`
      save({ ...state, stage: approved ? 'ready' : 'review_failed', note: detail })
      say(
        task,
        approved
          ? `${detail} para ${state.ticketKey}. Pulsa «Crear -dev/-stg y PR» cuando quieras llevarla a ${state.plan.targets.filter((target) => target.role !== 'test').map((target) => target.destination).join(' y ')}.`
          : `${detail} para ${state.ticketKey}. No creo las -dev ni las -stg. ${review.summary ?? ''}`.trim(),
      )
    }
  }

  return {
    plan,
    confirm,
    promote,
    tick,
    list: (): Delivery[] =>
      states().map((state) => {
        const visible: Stored = { ...state }
        delete visible.reviewedHead
        return visible
      }),
    start() {
      timer = setInterval(tick, config.pollMs ?? POLL_MS)
      timer.unref()
    },
    stop() {
      if (timer) clearInterval(timer)
    },
  }
}

export type DeliveryService = ReturnType<typeof createDelivery>
