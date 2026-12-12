import { runProcess } from './process.ts'

export interface CloudIssue {
  number: number
  title: string
  state: 'OPEN' | 'CLOSED'
  labels: string[]
  lastComment?: string
}

export interface CloudPull {
  number: number
  head: string
  base: string
  state: 'OPEN' | 'MERGED' | 'CLOSED'
  draft: boolean
  conflict: boolean
  ci: 'ok' | 'bad' | 'pending' | 'none'
  labels?: string[]
  failed?: string[]
  stuck?: string
}

export interface CloudSnapshot {
  issues: CloudIssue[]
  pulls: CloudPull[]
}

export interface CloudView {
  phase: string
  fingerprint: Record<string, string>
  blocked: CloudIssue[]
  conflicts: CloudPull[]
  stuck: CloudPull[]
  landed: boolean
}

const GH_TIMEOUT_MS = 60_000
const BUSY_LABELS = ['ia-dev', 'ia-cola', 'ia-trabajando']
const RELEASE_BASES = ['staging', 'master', 'main']
const OK_CHECKS = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED'])
const BAD_CHECKS = new Set(['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE'])
const IA_FIX_JOBS = /^(sonarqube|phpcs|phpstan.*|phpunit.*|eslint|stylelint|cspell)$/i
const AGGREGATOR_JOBS = /ci passed/i

interface RawCheck {
  name?: string | null
  context?: string | null
  conclusion?: string | null
  state?: string | null
  status?: string | null
}

export const failedChecks = (checks: RawCheck[] | null | undefined) =>
  (checks ?? [])
    .filter((check) => BAD_CHECKS.has((check.conclusion || check.state || check.status || '').toUpperCase()))
    .map((check) => check.name || check.context || '')
    .filter((name) => name && !AGGREGATOR_JOBS.test(name))

export const stuckReason = (pull: Pick<CloudPull, 'state' | 'base' | 'ci' | 'labels' | 'failed'>, lastFixComment?: string) => {
  if (pull.state !== 'OPEN' || RELEASE_BASES.includes(pull.base) || pull.ci !== 'bad') return undefined
  if (pull.labels?.includes('ia-bloqueado') || pull.labels?.includes('ia-fix-3')) return lastFixComment || 'ia-fix dejó el PR en ia-bloqueado'
  const failed = pull.failed ?? []
  if (failed.length && !failed.some((name) => IA_FIX_JOBS.test(name))) return `ia-fix no actúa: solo fallaron jobs que no son de calidad de código (${failed.join(', ')})`
  return undefined
}

export const ciOf = (checks: RawCheck[] | null | undefined): CloudPull['ci'] => {
  if (!checks?.length) return 'none'
  const values = checks.map((check) => (check.conclusion || check.state || check.status || '').toUpperCase())
  if (values.some((value) => BAD_CHECKS.has(value))) return 'bad'
  if (values.every((value) => OK_CHECKS.has(value))) return 'ok'
  return 'pending'
}

const gh = async (repoPath: string, args: string[]) => {
  const result = await runProcess('gh', args, { cwd: repoPath, timeoutMs: GH_TIMEOUT_MS })
  if (result.code !== 0) throw new Error(`gh ${args.slice(0, 2).join(' ')}: ${(result.stderr || result.stdout).trim().slice(0, 200)}`)
  return JSON.parse(result.stdout || '[]') as unknown
}

export const readCloud = async (repoPath: string, key: string): Promise<CloudSnapshot> => {
  const rawIssues = (await gh(repoPath, ['issue', 'list', '--state', 'all', '--limit', '50', '--search', `${key} in:title`, '--json', 'number,title,state,labels'])) as Array<{
    number: number
    title: string
    state: 'OPEN' | 'CLOSED'
    labels: Array<{ name: string }>
  }>
  const issues: CloudIssue[] = []
  for (const issue of rawIssues.filter((item) => item.title.toUpperCase().includes(key))) {
    const labels = issue.labels.map((label) => label.name)
    let lastComment: string | undefined
    if (issue.state === 'OPEN' && labels.includes('ia-bloqueado')) {
      const view = (await gh(repoPath, ['issue', 'view', String(issue.number), '--json', 'comments'])) as { comments?: Array<{ body: string }> }
      lastComment = view.comments?.at(-1)?.body.replace(/\s+/g, ' ').trim().slice(0, 600)
    }
    issues.push({ number: issue.number, title: issue.title, state: issue.state, labels, ...(lastComment && { lastComment }) })
  }
  const rawPulls = (await gh(repoPath, ['pr', 'list', '--state', 'all', '--limit', '100', '--json', 'number,title,headRefName,baseRefName,state,isDraft,mergeable,statusCheckRollup,labels'])) as Array<{
    number: number
    title: string
    headRefName: string
    baseRefName: string
    state: 'OPEN' | 'MERGED' | 'CLOSED'
    isDraft: boolean
    mergeable?: string
    statusCheckRollup?: RawCheck[]
    labels?: Array<{ name: string }>
  }>
  const pulls: CloudPull[] = []
  for (const raw of rawPulls.filter((pull) => pull.headRefName.toUpperCase().includes(key) || pull.title.toUpperCase().includes(key))) {
    const pull: CloudPull = {
      number: raw.number,
      head: raw.headRefName,
      base: raw.baseRefName,
      state: raw.state,
      draft: raw.isDraft,
      conflict: raw.state === 'OPEN' && raw.mergeable === 'CONFLICTING',
      ci: ciOf(raw.statusCheckRollup),
      labels: (raw.labels ?? []).map((label) => label.name),
      failed: failedChecks(raw.statusCheckRollup),
    }
    let lastFixComment: string | undefined
    if (stuckReason(pull) && (pull.labels!.includes('ia-bloqueado') || pull.labels!.includes('ia-fix-3'))) {
      const view = (await gh(repoPath, ['pr', 'view', String(pull.number), '--json', 'comments'])) as { comments?: Array<{ body: string }> }
      lastFixComment = view.comments
        ?.filter((comment) => /ia-fix/.test(comment.body) && /^\s*🚧/u.test(comment.body))
        .at(-1)
        ?.body.replace(/<!--.*?-->/gs, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 600)
    }
    const stuck = stuckReason(pull, lastFixComment)
    pulls.push(stuck ? { ...pull, stuck } : pull)
  }
  return { issues, pulls }
}

const CI_TEXT = { ok: 'CI ✅', bad: 'CI ❌', pending: 'CI ⏳', none: 'sin CI' } as const

const issueText = (issue: CloudIssue) => {
  if (issue.state === 'CLOSED') return `#${issue.number} cerrado`
  if (issue.labels.includes('ia-bloqueado')) return `#${issue.number} bloqueado`
  if (issue.labels.includes('ia-trabajando')) return `#${issue.number} ia-dev trabajando`
  if (issue.labels.includes('ia-cola')) return `#${issue.number} en cola`
  if (issue.labels.includes('ia-dev')) return `#${issue.number} por arrancar`
  if (issue.labels.includes('ia-mergeado-dev')) return `#${issue.number} en develop`
  if (issue.labels.includes('ia-listo')) return `#${issue.number} con PR`
  return `#${issue.number} abierto`
}

const pullText = (pull: CloudPull) => {
  if (pull.state === 'MERGED') return `PR #${pull.number} → ${pull.base} mergeado`
  if (pull.state === 'CLOSED') return `PR #${pull.number} → ${pull.base} cerrado`
  const extra = pull.conflict ? ' · conflicto' : pull.stuck ? ' · ia-fix no pudo' : RELEASE_BASES.includes(pull.base) ? ' · espera revisión' : ''
  return `PR #${pull.number} → ${pull.base}${pull.draft ? ' (borrador)' : ''}: ${CI_TEXT[pull.ci]}${extra}`
}

export const viewCloud = (snapshot: CloudSnapshot): CloudView => {
  const open = snapshot.issues.filter((issue) => issue.state === 'OPEN')
  const blocked = open.filter((issue) => issue.labels.includes('ia-bloqueado'))
  const busy = open.filter((issue) => issue.labels.some((label) => BUSY_LABELS.includes(label)))
  const inFlight = snapshot.pulls.filter((pull) => pull.state === 'OPEN' && !RELEASE_BASES.includes(pull.base))
  const landed =
    snapshot.issues.length > 0 &&
    !blocked.length &&
    !busy.length &&
    !inFlight.length &&
    snapshot.pulls.some((pull) => pull.state === 'MERGED' && pull.base === 'develop')

  const fingerprint: Record<string, string> = {}
  for (const issue of snapshot.issues) fingerprint[`issue #${issue.number}`] = issueText(issue)
  for (const pull of snapshot.pulls) fingerprint[`PR #${pull.number}`] = pullText(pull)

  const parts = [
    ...snapshot.issues.filter((issue) => issue.state === 'OPEN').map(issueText),
    ...snapshot.pulls.filter((pull) => pull.state === 'OPEN').map(pullText),
  ]
  const phase = landed
    ? 'Quedó en develop: toca validar en Dev'
    : parts.length
      ? parts.join(' · ')
      : snapshot.issues.length
        ? 'Issues cerrados, sin PR abiertos'
        : 'Sin issues en GitHub'
  return { phase, fingerprint, blocked, conflicts: snapshot.pulls.filter((pull) => pull.conflict), stuck: snapshot.pulls.filter((pull) => pull.stuck), landed }
}

export const cloudChanges = (before: Record<string, string> | undefined, after: Record<string, string>) =>
  before ? Object.entries(after).filter(([key, value]) => before[key] !== value).map(([, value]) => value) : []
