import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { bitbucketRepository, readCredentials } from './providers/bitbucket.ts'
import { githubRepository } from './providers/github.ts'
import { git, runProcess } from './process.ts'

export type HostingKind = 'github' | 'bitbucket' | 'acquia' | 'unknown'

export interface PullRef {
  number: number
  url: string
}

export interface RecentChecks {
  pull: number
  failing: string[]
}

export interface PullInput {
  source: string
  destination: string
  title: string
  body: string
  workDir: string
}

export interface Hosting {
  kind: HostingKind
  label: string
  canPush: boolean
  openPull(source: string, destination: string): Promise<PullRef | null>
  createPull(input: PullInput): Promise<PullRef>
  recentChecks(destination: string): Promise<RecentChecks | null>
}

export interface HostingSettings {
  bitbucketEnvFile: string
  ghBin?: string
  bitbucketApi?: string
}

const RED_CHECK = /^(FAILURE|ERROR|TIMED_OUT|ACTION_REQUIRED|FAILED|STOPPED)$/
const ACQUIA = /(hosting\.acquia\.com|acquia-sites\.com|\.acquia\.com)[:/]/i
const GH_TIMEOUT_MS = 60_000
const BITBUCKET_API = 'https://api.bitbucket.org/2.0'

export const hostingKind = (remote: string): HostingKind => {
  if (ACQUIA.test(remote)) return 'acquia'
  if (githubRepository(remote)) return 'github'
  if (bitbucketRepository(remote)) return 'bitbucket'
  return 'unknown'
}

const withoutPulls = (kind: HostingKind, label: string): Hosting => ({
  kind,
  label,
  canPush: false,
  openPull: async () => null,
  recentChecks: async () => null,
  createPull: async () => {
    throw new Error(`${label}: Branch Manager no sube ramas ni abre PR en este remoto.`)
  },
})

const github = (slug: string, ghBin: string): Hosting => {
  const gh = async (args: string[]) => {
    const result = await runProcess(ghBin, args, { cwd: process.cwd(), timeoutMs: GH_TIMEOUT_MS })
    if (result.code !== 0) throw new Error(`gh ${args.slice(0, 2).join(' ')} falló: ${(result.stderr || result.stdout).trim().slice(0, 300)}`)
    return result.stdout
  }
  return {
    kind: 'github',
    label: `GitHub ${slug}`,
    canPush: true,
    async openPull(source, destination) {
      const list = JSON.parse(
        await gh(['pr', 'list', '-R', slug, '--head', source, '--base', destination, '--state', 'open', '--json', 'number,url', '--limit', '5']),
      ) as PullRef[]
      return list[0] ?? null
    },
    async recentChecks(destination) {
      const list = JSON.parse(
        await gh(['pr', 'list', '-R', slug, '--base', destination, '--state', 'all', '--limit', '5', '--json', 'number,statusCheckRollup']),
      ) as Array<{ number: number; statusCheckRollup: Array<{ name?: string; context?: string; conclusion?: string; state?: string }> }>
      const pull = list.find((item) => item.statusCheckRollup.length)
      if (!pull) return null
      const failing = pull.statusCheckRollup.filter((check) => RED_CHECK.test(check.conclusion || check.state || '')).map((check) => check.name ?? check.context ?? 'check')
      return { pull: pull.number, failing }
    },
    async createPull({ source, destination, title, body, workDir }) {
      const file = join(workDir, `pr-${destination.replace(/[^\w.-]/g, '-')}.md`)
      writeFileSync(file, body)
      const output = await gh(['pr', 'create', '-R', slug, '--base', destination, '--head', source, '--title', title, '--body-file', file])
      const url = output.trim().split('\n').pop() ?? ''
      const number = Number(url.match(/\/pull\/(\d+)/)?.[1])
      if (!number) throw new Error(`gh pr create no devolvió la URL del PR: ${output.slice(0, 200)}`)
      return { number, url }
    },
  }
}

interface BitbucketPull {
  id: number
  links: { html: { href: string } }
}

const bitbucket = (repository: { workspace: string; slug: string }, settings: HostingSettings): Hosting => {
  const base = `${settings.bitbucketApi ?? BITBUCKET_API}/repositories/${repository.workspace}/${repository.slug}`
  const call = async <T>(path: string, init: RequestInit = {}) => {
    const response = await fetch(`${base}${path}`, {
      ...init,
      headers: { Authorization: readCredentials(settings.bitbucketEnvFile), Accept: 'application/json', 'Content-Type': 'application/json' },
    })
    if (!response.ok) throw new Error(`Bitbucket respondió ${response.status}: ${(await response.text()).slice(0, 300)}`)
    return (await response.json()) as T
  }
  const toRef = (pull: BitbucketPull): PullRef => ({ number: pull.id, url: pull.links.html.href })
  return {
    kind: 'bitbucket',
    label: `Bitbucket ${repository.workspace}/${repository.slug}`,
    canPush: true,
    async openPull(source, destination) {
      const query = encodeURIComponent(`source.branch.name="${source}" AND destination.branch.name="${destination}" AND state="OPEN"`)
      const page = await call<{ values: BitbucketPull[] }>(`/pullrequests?q=${query}&pagelen=5`)
      return page.values[0] ? toRef(page.values[0]) : null
    },
    async recentChecks(destination) {
      const query = encodeURIComponent(`destination.branch.name="${destination}"`)
      const page = await call<{ values: BitbucketPull[] }>(`/pullrequests?q=${query}&state=OPEN&state=MERGED&state=DECLINED&sort=-created_on&pagelen=5`)
      for (const pull of page.values) {
        const statuses = await call<{ values: Array<{ state: string; name?: string; key?: string }> }>(`/pullrequests/${pull.id}/statuses?pagelen=20`)
        if (!statuses.values.length) continue
        return { pull: pull.id, failing: statuses.values.filter((status) => RED_CHECK.test(status.state)).map((status) => status.name ?? status.key ?? 'pipeline') }
      }
      return null
    },
    async createPull({ source, destination, title, body }) {
      const pull = await call<BitbucketPull>('/pullrequests', {
        method: 'POST',
        body: JSON.stringify({
          title,
          description: body,
          source: { branch: { name: source } },
          destination: { branch: { name: destination } },
          close_source_branch: false,
        }),
      })
      return toRef(pull)
    },
  }
}

export const hostingFor = async (repoPath: string, settings: HostingSettings): Promise<Hosting> => {
  const remote = await git(repoPath, ['remote', 'get-url', 'origin'])
  if (!remote.ok) return withoutPulls('unknown', 'Sin remoto origin')
  const kind = hostingKind(remote.output)
  if (kind === 'github') return github(githubRepository(remote.output)!, settings.ghBin ?? 'gh')
  if (kind === 'bitbucket') return bitbucket(bitbucketRepository(remote.output)!, settings)
  if (kind === 'acquia') return withoutPulls('acquia', 'Git de Acquia')
  return withoutPulls('unknown', 'Remoto sin soporte de PR')
}
