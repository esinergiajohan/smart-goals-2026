import { hostingKind } from './delivery-hosting.ts'
import { git, runProcess } from './process.ts'
import { githubRepository } from './providers/github.ts'

export type CloudStatus = 'ok' | 'issues' | 'unavailable' | 'unknown'

export interface CloudCheck {
  portal: string
  route: 'cloud' | 'local'
  status: CloudStatus
  findings: string[]
  facts: string[]
}

export interface CloudPortal {
  name: string
  path: string
  productionBranch: string
  developmentBranch: string
}

export type Gh = (args: string[]) => Promise<string>

interface Run {
  conclusion: string | null
  status: string
  createdAt: string
  url: string
  databaseId?: number
}

const IA_DEV = 'ia-dev.yml'
const ALTERNATE_LOOPS: Array<[string, string]> = [['agentic-implement.yml', 'agentic-implement']]
const RED = new Set(['failure', 'timed_out', 'startup_failure'])
const QUIET = new Set(['skipped', 'cancelled', 'neutral'])
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic']
const GH_TIMEOUT_MS = 60_000
const WORKFLOW_STATE: Record<string, string> = {
  disabled_manually: 'desactivado a mano',
  disabled_inactivity: 'desactivado por inactividad',
  disabled_fork: 'desactivado',
}

const day = (iso: string) => {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Bogota', day: 'numeric', month: 'numeric' }).formatToParts(new Date(iso))
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value)
  return `${value('day')}-${MONTHS[value('month') - 1]}`
}

const parse = <T>(text: string, fallback: T): T => (text.trim() ? (JSON.parse(text) as T) : fallback)

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

export const ghCli =
  (bin = 'gh'): Gh =>
  async (args) => {
    const result = await runProcess(bin, args, { cwd: process.cwd(), timeoutMs: GH_TIMEOUT_MS })
    if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim().slice(0, 200) || `gh terminó con código ${result.code}`)
    return result.stdout
  }

const hasLabel = async (gh: Gh, slug: string, label: string) =>
  parse<Array<{ name: string }>>(await gh(['label', 'list', '-R', slug, '--search', label, '--json', 'name', '--limit', '50']), []).some((item) => item.name === label)

const productionCi = async (gh: Gh, slug: string, branch: string) => {
  const runs = parse<Run[]>(await gh(['run', 'list', '-R', slug, '--workflow', 'ci.yml', '--branch', branch, '--limit', '20', '--json', 'conclusion,status,createdAt,url,databaseId']), [])
  const completed = runs.filter((run) => run.status === 'completed' && !QUIET.has(run.conclusion ?? ''))
  if (!completed.length || !RED.has(completed[0].conclusion ?? '')) return null
  let streak = 0
  while (streak < completed.length && RED.has(completed[streak].conclusion ?? '')) streak++
  const jobs = parse<{ jobs: Array<{ name: string; conclusion: string | null }> }>(
    await gh(['run', 'view', String(completed[0].databaseId), '-R', slug, '--json', 'jobs']),
    { jobs: [] },
  ).jobs
    .filter((job) => RED.has(job.conclusion ?? '') && !/passed$/i.test(job.name))
    .map((job) => `«${job.name}»`)
  const since = `${streak === completed.length ? 'al menos ' : ''}el ${day(completed[streak - 1].createdAt)}`
  return `el CI de ${branch} está en rojo desde ${since}${jobs.length ? ` en ${jobs.join(', ')}` : ''} (${completed[0].url}).`
}

export const checkCloud = async (portal: CloudPortal, route: 'cloud' | 'local', gh: Gh): Promise<CloudCheck> => {
  const findings: string[] = []
  const facts: string[] = []
  const result = (status: CloudStatus): CloudCheck => ({ portal: portal.name, route, status, findings, facts })
  const remote = await git(portal.path, ['remote', 'get-url', 'origin'])
  const slug = remote.ok ? githubRepository(remote.output) : null
  if (!slug) {
    const kind = remote.ok ? hostingKind(remote.output) : 'unknown'
    const where = kind === 'acquia' ? 'en el Git de Acquia' : kind === 'bitbucket' ? 'en Bitbucket' : 'fuera de GitHub'
    findings.push(`el repositorio está ${where}: ia-dev solo funciona en GitHub.`)
    return result(route === 'cloud' ? 'issues' : 'unavailable')
  }

  const branches = [...new Set([portal.productionBranch, portal.developmentBranch])]
  const withFile: string[] = []
  for (const branch of branches) {
    if ((await git(portal.path, ['cat-file', '-e', `origin/${branch}:.github/workflows/${IA_DEV}`])).ok) withFile.push(branch)
  }

  try {
    const workflows = parse<Array<{ path: string; state: string }>>(await gh(['workflow', 'list', '-R', slug, '--all', '--json', 'path,state']), [])
    const states = new Map(workflows.map((workflow) => [workflow.path.split('/').pop() ?? workflow.path, workflow.state]))
    const iaDev = states.get(IA_DEV)
    if (!iaDev) {
      findings.push(
        withFile.length
          ? `${IA_DEV} está en ${withFile.join(' y ')}, pero GitHub no lo tiene registrado como workflow.`
          : `no tiene ia-dev: .github/workflows/${IA_DEV} no está en ${branches.join(' ni en ')}.`,
      )
      for (const [file, label] of ALTERNATE_LOOPS) {
        if (!states.has(file)) continue
        const ran = parse<unknown[]>(await gh(['run', 'list', '-R', slug, '--workflow', file, '--limit', '1', '--json', 'databaseId']), []).length > 0
        const labeled = await hasLabel(gh, slug, label)
        const gaps = [!ran && 'nunca ha corrido', !labeled && `la etiqueta ${label} no existe`].filter(Boolean)
        findings.push(gaps.length ? `el loop ${label} existe, pero ${gaps.join(' y ')}.` : `el loop ${label} existe y tiene corridas, pero Branch Manager no lo usa.`)
      }
    } else {
      if (iaDev !== 'active') findings.push(`el workflow ia-dev está ${WORKFLOW_STATE[iaDev] ?? iaDev} en GitHub.`)
      if (!(await hasLabel(gh, slug, 'ia-dev'))) findings.push('no existe la etiqueta ia-dev: los issues no entran a la cola.')
      const runs = parse<Run[]>(await gh(['run', 'list', '-R', slug, '--workflow', IA_DEV, '--limit', '10', '--json', 'conclusion,status,createdAt,url']), [])
      const completed = runs.filter((run) => run.status === 'completed' && !QUIET.has(run.conclusion ?? ''))
      let streak = 0
      while (streak < completed.length && RED.has(completed[streak].conclusion ?? '')) streak++
      if (!runs.length) findings.push('ia-dev nunca ha corrido.')
      else if (streak) findings.push(`${streak === 1 ? 'la última corrida' : `las últimas ${streak} corridas`} de ia-dev ${streak === 1 ? 'falló' : 'fallaron'} (la más reciente el ${day(completed[0].createdAt)}: ${completed[0].url}).`)
      else facts.push(`ia-dev activo; última corrida el ${day(runs[0].createdAt)}${completed[0] ? ` (${completed[0].conclusion})` : ''}.`)
    }
    if (findings.length && states.has('ci.yml')) {
      const ci = await productionCi(gh, slug, portal.productionBranch)
      if (ci) findings.push(ci)
    }
  } catch (error) {
    findings.push(`no pude consultar GitHub (${error instanceof Error ? error.message : 'error desconocido'}).`)
    return result('unknown')
  }
  if (route === 'local') return result('unavailable')
  return result(findings.length ? 'issues' : 'ok')
}

export const cloudNote = (check: CloudCheck) => {
  const head = {
    ok: `*Nube:* todo OK con ia-dev en ${check.portal}. El ticket se trabaja por issues en la nube.`,
    issues: `*Nube:* ${check.portal} tiene ia-dev, pero falla esto. El ticket va por issues en la nube:`,
    unavailable: `*Nube:* no se puede usar en ${check.portal}; el ticket se trabaja en local. Lo que falla:`,
    unknown: `*Nube:* no pude comprobar la nube de ${check.portal}; el ticket se trabaja ${check.route === 'cloud' ? 'por issues en la nube' : 'en local'}.`,
  }[check.status]
  const lines = check.status === 'ok' ? check.facts : check.findings
  return [head, ...lines.map((line) => `* ${line.startsWith('ia-dev') ? line : capitalize(line)}`)].join('\n')
}
