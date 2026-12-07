import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAgentRunner } from './agent-runner.ts'
import { AGENTS_ROUTE, createAgentsHandler } from './agents-api.ts'
import { CARDS_ROUTE, createCardsHandler } from './cards-api.ts'
import { createToderoRunner } from './todero-runner.ts'
import { createIngestRunner } from './ingest-runner.ts'
import { openDatabase } from './db/client.ts'
import { HttpError, sendJson } from './http.ts'
import { createJiraRoutes } from './jira-api.ts'
import { createPlanRunner } from './plan-runner.ts'
import { createPlansHandler, PLANS_ROUTE } from './plans-api.ts'
import { createReleasesHandlers, RELEASE_GRAPH_ROUTE, RELEASES_ROUTE } from './releases-api.ts'
import { createReportHandler, REPORT_ROUTE } from './report-api.ts'
import {
  createPullRequestsHandlers,
  METRICS_ROUTE,
  PULL_REQUESTS_ROUTE,
  PULL_REQUESTS_SYNC_ROUTE,
} from './pull-requests-api.ts'
import { createRepositoriesHandler, REPOSITORIES_ROUTE } from './repositories-api.ts'
import { createReviewRunner } from './review-runner.ts'
import { createReviewsHandler, REVIEWS_ROUTE } from './reviews-api.ts'

const ROOT_DIR = fileURLToPath(new URL('../../', import.meta.url))
const DEFAULT_KIT_HOME = fileURLToPath(new URL('../../../pr-review', import.meta.url))
const ENV_FILE = `${ROOT_DIR}.env`
const HOST = '127.0.0.1'
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1'])
const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH'])

if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE)

const port = Number(process.env.BRANCH_SERVER_PORT ?? 8787)
const db = openDatabase(process.env.BRANCH_DB_PATH ?? `${ROOT_DIR}data/branch-manager.db`)
const jiraRoutes = createJiraRoutes(process.env)
const cardsHandler = createCardsHandler(db)
const agentRunner = createAgentRunner(db, {
  claudeBin: process.env.CLAUDE_BIN ?? 'claude',
  claudeConfigDir: process.env.BRANCH_CLAUDE_CONFIG_DIR ?? process.env.CLAUDE_CONFIG_DIR,
  model: process.env.AGENT_MODEL ?? 'opus',
  effort: process.env.AGENT_EFFORT ?? 'medium',
  runsDir: process.env.BRANCH_AGENT_RUNS_DIR ?? join(homedir(), '.branch-manager', 'agent-runs'),
  watchdogMinutes: Number(process.env.AGENT_WATCHDOG_MIN ?? 120),
  jiraEnv: process.env,
})
agentRunner.start()
const ingestRunner = createIngestRunner(db, {
  slackUserId: process.env.INGEST_SLACK_USER_ID ?? 'U07LMKD8620',
  channels: [
    { id: 'C0BQDSXKCP6', name: 'alertas-preventivo', scope: 'all' },
    { id: 'C02AN53RSAY', name: 'equipo-soporte', scope: 'mentions' },
  ],
  directMessages: [
    { id: 'D0B37BBHKR6', name: 'Andres (Lead Dev)' },
    { id: 'D0A8SS30LD9', name: 'Dayanna Calderón (PM)' },
    { id: 'D08VAJTN4AY', name: 'Wilmer Soto (Developer Drupal)' },
  ],
  deploymentChannelsQuery: 'todos los canales cuyo nombre empieza por despliegue-',
  intervalMinutes: Number(process.env.INGEST_INTERVAL_MIN ?? 10),
  workingHours: { from: 7, to: 19, days: [1, 2, 3, 4, 5], timeZone: 'America/Bogota' },
  lookbackMinutes: 120,
  model: process.env.INGEST_MODEL ?? 'claude-haiku-5-5',
  effort: process.env.INGEST_EFFORT ?? 'low',
  claudeBin: process.env.CLAUDE_BIN ?? 'claude',
  claudeConfigDir: process.env.BRANCH_CLAUDE_CONFIG_DIR ?? process.env.CLAUDE_CONFIG_DIR,
  jiraEnv: process.env,
}, () => agentRunner.tick())
ingestRunner.start()
const toderoRunner = createToderoRunner(db, {
  claudeBin: process.env.CLAUDE_BIN ?? 'claude',
  claudeConfigDir: process.env.BRANCH_CLAUDE_CONFIG_DIR ?? process.env.CLAUDE_CONFIG_DIR,
  model: process.env.TODERO_MODEL ?? 'claude-haiku-5-5',
  effort: process.env.TODERO_EFFORT ?? 'low',
  intervalMinutes: Number(process.env.TODERO_INTERVAL_MIN ?? 60),
  workingHours: { from: 7, to: 19, days: [1, 2, 3, 4, 5], timeZone: 'America/Bogota' },
  jiraEnv: process.env,
})
toderoRunner.start()
const agentsHandler = createAgentsHandler(db, ingestRunner, agentRunner, toderoRunner, process.env)
const repositoriesHandler = createRepositoriesHandler(db)
const reviewConfig = {
  kitHome: process.env.PR_REVIEW_KIT_HOME ?? DEFAULT_KIT_HOME,
  reviewsDir: process.env.BRANCH_REVIEWS_DIR ?? join(homedir(), '.branch-manager', 'reviews'),
  pythonBin: process.env.PR_REVIEW_PYTHON ?? 'python3',
  claudeBin: process.env.CLAUDE_BIN ?? 'claude',
  claudeConfigDir: process.env.BRANCH_CLAUDE_CONFIG_DIR ?? process.env.CLAUDE_CONFIG_DIR,
  model: process.env.BRANCH_REVIEW_MODEL,
  jiraEnv: process.env,
}
const reviewRunner = createReviewRunner(db, reviewConfig)
const reviewsHandler = createReviewsHandler(db, reviewRunner)
const plansHandler = createPlansHandler(db, createPlanRunner(db, reviewConfig), process.env)
const releasesHandlers = createReleasesHandlers(db)
const pullRequestsHandlers = createPullRequestsHandlers(db, {
  bitbucketEnvFile: process.env.BITBUCKET_ENV_FILE ?? '/Volumes/KINGSTON/7777/gitHub/bitbucket-mvp/.env',
})

const isLocalHost = (host: string | undefined) => {
  try {
    return LOCAL_HOSTNAMES.has(new URL(`http://${host}`).hostname)
  } catch {
    return false
  }
}

const server = createServer(async (req, res) => {
  try {
    if (!isLocalHost(req.headers.host)) throw new HttpError(403, 'Solo se aceptan peticiones locales.')
    if (BODY_METHODS.has(req.method ?? '') && !req.headers['content-type']?.startsWith('application/json')) {
      throw new HttpError(415, 'El cuerpo debe enviarse como application/json.')
    }

    const { pathname } = new URL(req.url ?? '/', 'http://localhost')
    const jiraHandler = jiraRoutes[pathname]
    if (jiraHandler && req.method === 'GET') return await jiraHandler(req, res)
    if (pathname === CARDS_ROUTE || pathname.startsWith(`${CARDS_ROUTE}/`)) return await cardsHandler(req, res, pathname)
    if (pathname === AGENTS_ROUTE || pathname.startsWith(`${AGENTS_ROUTE}/`)) return await agentsHandler(req, res, pathname)
    if (pathname === REPOSITORIES_ROUTE) return await repositoriesHandler(req, res)
    if (pathname === REVIEWS_ROUTE) return await reviewsHandler(req, res)
    if (pathname === PULL_REQUESTS_ROUTE) return await pullRequestsHandlers.pullRequests(req, res)
    if (pathname === PULL_REQUESTS_SYNC_ROUTE) return await pullRequestsHandlers.sync(req, res)
    if (pathname === PLANS_ROUTE || pathname.startsWith(`${PLANS_ROUTE}/`)) return await plansHandler(req, res, pathname)
    if (pathname === RELEASES_ROUTE) return await releasesHandlers.releases(req, res)
    if (pathname === RELEASE_GRAPH_ROUTE) return await releasesHandlers.graph(req, res)
    if (pathname === REPORT_ROUTE) return await createReportHandler(db)(req, res)
    if (pathname === METRICS_ROUTE) return await pullRequestsHandlers.metrics(req, res)

    throw new HttpError(404, 'Ruta no encontrada.')
  } catch (error) {
    if (error instanceof HttpError) return sendJson(res, error.status, { error: error.message })
    console.error(error)
    sendJson(res, 500, { error: 'Error interno del servidor.' })
  }
})

server.listen(port, HOST, () => {
  console.log(`Branch Manager API en http://${HOST}:${port}`)
})

let closing = false
const shutdown = () => {
  if (closing) return
  closing = true
  server.close()
  void agentRunner.shutdown().finally(() => process.exit(0))
}
process.once('SIGTERM', shutdown)
process.once('SIGINT', shutdown)
