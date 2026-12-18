import type { PullRequestState } from '../../src/types/pullRequest.ts'
import { runProcess } from '../process.ts'
import { AUTHOR_PATTERN, type GitProvider, type PullRequestQuery, RateLimitError, type RemotePullRequest } from './types.ts'

const REMOTE = /github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/
const GH_TIMEOUT_MS = 60_000
const DETAIL_CONCURRENCY = 4
const BOT = /\[bot\]$/
const SEARCH_PER_MINUTE = 28
const RATE_LIMITED = /rate limit/i

interface GitHubUser {
  login: string
}

interface GitHubPull {
  number: number
  title: string
  state: 'open' | 'closed'
  merged_at: string | null
  closed_at: string | null
  created_at: string
  html_url: string
  user: GitHubUser
  merged_by: GitHubUser | null
  head: { ref: string }
  base: { ref: string }
}

interface GitHubReview {
  state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED' | 'PENDING'
  body: string | null
  user: GitHubUser | null
}

interface GitHubComment {
  user: GitHubUser | null
}

interface GitHubEvent {
  event: string
  actor: GitHubUser | null
}

interface GitHubCommit {
  author: GitHubUser | null
  parents: unknown[]
  commit: { committer: { date: string } | null; author: { name: string } | null }
}

export const githubRepository = (remoteUrl: string) => {
  const match = remoteUrl.trim().match(REMOTE)
  return match ? `${match[1]}/${match[2]}` : null
}

const gh = async <T>(args: string[]): Promise<T> => {
  const result = await runProcess('gh', ['api', ...args], { cwd: process.cwd(), timeoutMs: GH_TIMEOUT_MS })
  if (result.code !== 0) {
    const message = `GitHub (gh api) falló: ${result.stderr.trim().slice(0, 300)}`
    throw RATE_LIMITED.test(result.stderr) ? new RateLimitError(message) : new Error(message)
  }
  return JSON.parse(result.stdout) as T
}

const searchTimes: number[] = []
let searchTurn = Promise.resolve()

export const reserveSearches = (count: number, wait: boolean) => {
  const needed = Math.min(count, SEARCH_PER_MINUTE)
  const turn = searchTurn.then(async () => {
    for (;;) {
      const now = Date.now()
      while (searchTimes.length && now - searchTimes[0] >= 60_000) searchTimes.shift()
      if (searchTimes.length + needed <= SEARCH_PER_MINUTE) break
      if (!wait) throw new RateLimitError('Cuota de búsqueda de GitHub agotada por este minuto.')
      await new Promise((resolve) => setTimeout(resolve, 60_000 - (now - searchTimes[searchTimes.length + needed - SEARCH_PER_MINUTE - 1]) + 50))
    }
    for (let index = 0; index < count; index += 1) searchTimes.push(Date.now())
  })
  searchTurn = turn.catch(() => undefined)
  return turn
}

const pages = async <T>(path: string) => (await gh<T[][]>(['--paginate', '--slurp', path])).flat()

const mapLimit = async <T, R>(items: T[], limit: number, task: (item: T) => Promise<R>) => {
  const results: R[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await task(items[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

const isoSecond = (value: string | undefined, offsetSeconds = 0) =>
  value ? new Date(new Date(value).getTime() + offsetSeconds * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z') : undefined

const stateOf = (pull: GitHubPull): PullRequestState =>
  pull.merged_at ? 'MERGED' : pull.state === 'open' ? 'OPEN' : 'DECLINED'

export const createGitHubProvider = (remoteUrl: string): GitProvider => {
  const remote = githubRepository(remoteUrl)
  if (!remote) throw new Error(`El remoto ${remoteUrl} no es un repositorio de GitHub.`)
  let canonical: Promise<string> | undefined
  const repository = () => (canonical ??= gh<{ full_name: string }>([`repos/${remote}`]).then((repo) => repo.full_name))

  const search = async (terms: string[]) => {
    const query = [`repo:${await repository()}`, 'is:pr', ...terms].join(' ')
    const result = await gh<Array<{ items: Array<{ number: number }> }>>([
      '-X',
      'GET',
      'search/issues',
      '-f',
      `q=${query}`,
      '-f',
      'per_page=100',
      '--paginate',
      '--slurp',
    ])
    return result.flatMap((page) => page.items.map((item) => item.number))
  }

  const detail = async (number: number): Promise<RemotePullRequest> => {
    const base = `repos/${await repository()}`
    const [pull, reviews, issueComments, reviewComments, commits] = await Promise.all([
      gh<GitHubPull>([`${base}/pulls/${number}`]),
      pages<GitHubReview>(`${base}/pulls/${number}/reviews?per_page=100`),
      pages<GitHubComment>(`${base}/issues/${number}/comments?per_page=100`),
      pages<GitHubComment>(`${base}/pulls/${number}/comments?per_page=100`),
      pages<GitHubCommit>(`${base}/pulls/${number}/commits?per_page=100`),
    ])
    const author = pull.user.login
    const events = await pages<GitHubEvent>(`${base}/issues/${number}/events?per_page=100`)
    const closer =
      stateOf(pull) === 'DECLINED' ? events.filter((event) => event.event === 'closed').at(-1)?.actor?.login : undefined
    const reviewers = new Set(
      [
        ...reviews.map((review) => review.user?.login),
        ...issueComments.map((comment) => comment.user?.login),
        ...reviewComments.map((comment) => comment.user?.login),
        pull.merged_by?.login,
      ].filter((login): login is string => Boolean(login) && login !== author && !AUTHOR_PATTERN.test(login ?? '')),
    )
    const byReviewerCommit = (item: GitHubCommit) =>
      item.parents.length === 1 &&
      [item.author?.login, item.commit.author?.name].some((name) => name && reviewers.has(name))
    const byReviewer = (user: GitHubUser | null) => Boolean(user && user.login !== author && !BOT.test(user.login))

    return {
      externalId: pull.number,
      title: pull.title,
      sourceBranch: pull.head.ref,
      destinationBranch: pull.base.ref,
      state: stateOf(pull),
      url: pull.html_url,
      authorId: author,
      createdAt: new Date(pull.created_at).toISOString(),
      closedAt: pull.merged_at ?? pull.closed_at ?? undefined,
      approvedBy: [
        ...new Set(reviews.filter((review) => review.state === 'APPROVED' && review.user).map((review) => review.user!.login)),
      ],
      changesRequested: reviews.filter((review) => review.state === 'CHANGES_REQUESTED').length,
      pushesAfterOpen: commits.filter(
        (item) => item.commit.committer && item.commit.committer.date > pull.created_at,
      ).length,
      reviewerComments:
        reviews.filter((review) => byReviewer(review.user) && review.body?.trim()).length +
        issueComments.filter((comment) => byReviewer(comment.user)).length +
        reviewComments.filter((comment) => byReviewer(comment.user)).length,
      ...(pull.merged_by && { mergedBy: pull.merged_by.login }),
      ...(closer && { closedBy: closer }),
      reviewerCommits:
        commits.filter(byReviewerCommit).length +
        events.filter((event) => event.event === 'head_ref_force_pushed' && event.actor && reviewers.has(event.actor.login))
          .length,
    }
  }

  return {
    name: 'github',

    async currentUserId() {
      return (await gh<GitHubUser>(['user'])).login
    },

    async pullRequests(query: PullRequestQuery) {
      const filters = [
        ...(query.authorId ? [`author:${query.authorId}`] : []),
        ...(query.createdFrom || query.createdTo
          ? [`created:${isoSecond(query.createdFrom) ?? '*'}..${isoSecond(query.createdTo, -1) ?? '*'}`]
          : []),
      ]
      const searches = [
        ...(query.branches ?? []).map((branch) => [...filters, `head:${branch}`]),
        ...(query.branchContains ? [[...filters, `${query.branchContains} in:title`]] : []),
      ]
      const planned = searches.length ? searches : [filters]
      await reserveSearches(planned.length, query.waitForQuota === true)
      const numbers = new Set<number>()
      for (const terms of planned) {
        for (const number of await search(terms)) numbers.add(number)
      }
      return mapLimit([...numbers], DETAIL_CONCURRENCY, detail)
    },
  }
}
