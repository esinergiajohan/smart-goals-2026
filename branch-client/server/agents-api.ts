import type { IncomingMessage, ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { asc, desc, eq, like } from 'drizzle-orm'
import type {
  Agent,
  AgentMessage,
  AgentsOverview,
  AgentTask,
  AgentTaskKind,
  AgentTaskStatus,
  ApprovalStage,
  MessageTemplate,
  PortalHold,
  ReleaseApproval,
} from '../src/types/agents.ts'
import { isActiveTask, levelFromXp, planQueue } from '../src/utils/agents.ts'
import { seedAgentDefaults } from './agents-seed.ts'
import type { Db } from './db/client.ts'
import { agentMessages, agents, agentTasks, messageTemplates, portalHolds, portalTicketConfig, releaseApprovals, repositories, ticketIntake, tickets, ticketWatch, ticketWatchPrefs } from './db/schema.ts'
import { HttpError, readJson, sendJson } from './http.ts'
import { approveTasks, enqueueTask } from './agent-queue.ts'
import { createEstimator, parseEstimateInput } from './estimator.ts'
import type { AgentRunner } from './agent-runner.ts'
import type { DeliveryService } from './delivery.ts'
import { awardTaskXp } from './agent-xp.ts'
import { fetchIssueTriage, ISSUE_KEY, type JiraEnv } from './jira-api.ts'
import type { IngestRunner } from './ingest-runner.ts'
import type { ToderoRunner } from './todero-runner.ts'
import { applyIntake, ensureIntake, fetchConfigOptions, IntakeError, receiveAutomatically, seedPortalConfigs } from './ticket-intake.ts'
import { isClosedStatus } from './watch-audit.ts'

export const AGENTS_ROUTE = '/api/agents'

const MAX_TEXT = 4000
const MAX_TITLE = 300
const MESSAGE_LIMIT = 300
const TASK_KINDS: AgentTaskKind[] = ['code', 'client_followup', 'sla_config']
const STAGES: ApprovalStage[] = ['awaiting_client', 'approved_for_prod', 'blocked']
const DEMO_PREFIX = 'DEMO-'
const MAX_PASTED_KEYS = 20
const TICKET_KEYS = /[A-Z][A-Z0-9_]+-\d+/gi
const ESTIMATOR_SYNC_MS = 3 * 60 * 60_000

type TaskRow = typeof agentTasks.$inferSelect

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const invalid = (field: string): never => {
  throw new HttpError(400, `El campo «${field}» no es válido.`)
}

const parseText = (value: unknown, field: string, max = MAX_TEXT) =>
  typeof value === 'string' && value.trim() && value.length <= max ? value : invalid(field)

const parseInt0 = (value: unknown, field: string) =>
  typeof value === 'number' && Number.isInteger(value) ? value : invalid(field)

const parseBody = async (req: IncomingMessage) => {
  const body = await readJson(req)
  return isRecord(body) ? body : invalid('cuerpo')
}

const nowIso = () => new Date().toISOString()

export const createAgentsHandler = (db: Db, ingest: IngestRunner, runner: AgentRunner, todero: ToderoRunner, jiraEnv: JiraEnv, delivery?: DeliveryService) => {
  seedAgentDefaults(db)
  seedPortalConfigs(db)
  const estimator = createEstimator(db, jiraEnv, {
    claudeBin: process.env.CLAUDE_BIN ?? 'claude',
    claudeConfigDir: process.env.BRANCH_CLAUDE_CONFIG_DIR ?? process.env.CLAUDE_CONFIG_DIR,
    model: process.env.ESTIMATOR_MODEL ?? 'sonnet',
    effort: process.env.ESTIMATOR_EFFORT ?? 'medium',
    agentModel: process.env.ESTIMATOR_AGENT_MODEL ?? 'opus',
    agentEffort: process.env.ESTIMATOR_AGENT_EFFORT ?? 'medium',
    runsDir: process.env.BRANCH_ESTIMATE_RUNS_DIR ?? join(homedir(), '.branch-manager', 'estimate-runs'),
  })
  setInterval(() => void estimator.sync(), ESTIMATOR_SYNC_MS).unref()

  const portalNames = () => new Map(db.select().from(repositories).all().map((repo) => [repo.id, repo.name]))

  const loadTasks = (): AgentTask[] => {
    const names = portalNames()
    const rows = db.select().from(agentTasks).orderBy(asc(agentTasks.id)).all()
    return rows.map((row: TaskRow) => ({
      id: row.id,
      source: row.source,
      kind: row.kind,
      title: row.title,
      priority: row.priority,
      status: row.status,
      collaborators: row.collaborators,
      createdAt: row.createdAt,
      ...(row.sourceRef && { sourceRef: row.sourceRef }),
      ...(row.ticketKey && { ticketKey: row.ticketKey }),
      ...(row.repositoryId && { repositoryId: row.repositoryId, portal: names.get(row.repositoryId) }),
      ...(row.agentId && { agentId: row.agentId }),
      ...(row.phase && { phase: row.phase }),
      ...(row.summary && { summary: row.summary }),
      ...(row.error && { error: row.error }),
      ...(row.branch && { branch: row.branch }),
      inputTokens: row.inputTokens,
      outputTokens: row.outputTokens,
      cacheTokens: row.cacheTokens,
      costUsd: row.costUsd,
      ...(row.startedAt && { startedAt: row.startedAt }),
      ...(row.finishedAt && { finishedAt: row.finishedAt }),
    }))
  }

  const overview = (): AgentsOverview => {
    const agentRows = db.select().from(agents).orderBy(asc(agents.id)).all()
    const names = portalNames()
    const tasks = loadTasks()
    const holds: PortalHold[] = db
      .select()
      .from(portalHolds)
      .all()
      .map((hold) => ({
        repositoryId: hold.repositoryId,
        portal: names.get(hold.repositoryId) ?? `#${hold.repositoryId}`,
        since: hold.since,
        ...(hold.note && { note: hold.note }),
      }))

    const plan = planQueue(tasks, agentRows, new Set(holds.map((hold) => hold.repositoryId)))
    const decorated = tasks.map((task) => ({
      ...task,
      ...(plan.positions.has(task.id) && { position: plan.positions.get(task.id) }),
      ...(plan.blocked.has(task.id) && { blockedBy: plan.blocked.get(task.id) }),
    }))
    const active = decorated.filter(isActiveTask)

    const agentList: Agent[] = agentRows.map((row) => {
      const own = active.find((task) => task.agentId === row.id)
      const helping = active.find((task) => task.status === 'running' && task.collaborators.includes(row.slug))
      const { level, progress } = levelFromXp(row.xp)
      return {
        id: row.id,
        slug: row.slug,
        name: row.name,
        role: row.role,
        definition: row.definition,
        kind: row.kind,
        color: row.color,
        xp: row.xp,
        level,
        levelProgress: progress,
        tasksDone: row.tasksDone,
        status:
          row.slug === 'todero' && todero.status().running
            ? 'working'
            : own
              ? own.status === 'waiting_user' ? 'waiting_user' : 'working'
              : helping ? 'working' : 'idle',
        ...(row.slug === 'todero' && todero.status().running && { activity: todero.status().progress ?? 'Recorriendo tickets' }),
        ...(own && { currentTaskId: own.id }),
        ...(helping && { helpingTaskId: helping.id }),
      }
    })

    const messages: AgentMessage[] = db
      .select()
      .from(agentMessages)
      .orderBy(desc(agentMessages.id))
      .limit(MESSAGE_LIMIT)
      .all()
      .reverse()
      .map((row) => ({
        id: row.id,
        role: row.role,
        kind: row.kind,
        body: row.body,
        unread: row.role === 'agent' && !row.readAt,
        createdAt: row.createdAt,
        ...(row.taskId && { taskId: row.taskId }),
        ...(row.agentId && { agentId: row.agentId }),
      }))

    const templates: MessageTemplate[] = db
      .select()
      .from(messageTemplates)
      .all()
      .map(({ slug, stage, title, body }) => ({ slug, stage, title, body }))

    const approvals: ReleaseApproval[] = db
      .select()
      .from(releaseApprovals)
      .orderBy(asc(releaseApprovals.stagingAt))
      .all()
      .map((row) => ({
        ticketKey: row.ticketKey,
        summary: row.summary,
        stage: row.stage,
        stagingAt: row.stagingAt,
        ...(row.repositoryId && { repositoryId: row.repositoryId, portal: names.get(row.repositoryId) }),
        ...(row.approvedAt && { approvedAt: row.approvedAt }),
        ...(row.note && { note: row.note }),
      }))

    const intake = db
      .select()
      .from(ticketIntake)
      .orderBy(desc(ticketIntake.createdAt))
      .limit(30)
      .all()
      .filter((row) => row.stage !== 'dismissed')
      .map((row) => ({
        ticketKey: row.ticketKey,
        summary: row.summary,
        source: row.source,
        stage: row.stage,
        createdAt: row.createdAt,
        ...(row.repositoryId && { repositoryId: row.repositoryId, portal: names.get(row.repositoryId) }),
        ...(row.responseUrl && { responseUrl: row.responseUrl }),
        ...(row.report && { report: row.report }),
        ...(row.error && { error: row.error }),
      }))
    const portalConfigs = db
      .select()
      .from(portalTicketConfig)
      .all()
      .map((row) => ({ ...row, portal: names.get(row.repositoryId) ?? `#${row.repositoryId}` }))

    return {
      ingest: { ...ingest.status(), autorun: runner.enabled() },
      watch: (() => {
        const prefs = new Map(db.select().from(ticketWatchPrefs).all().map((row) => [row.ticketKey, row]))
        const byApplication = new Map(db.select().from(portalTicketConfig).all().map((row) => [row.application, row.repositoryId]))
        const cards = new Map(db.select().from(tickets).all().map((row) => [row.key, row.repositoryId]))
        return db
          .select()
          .from(ticketWatch)
          .all()
          .filter((row) => !isClosedStatus(row.status))
          .map(({ issueTypeId, parentIssueTypeId, slaText, application, slaRemainingMs, auditState, auditDate, ...row }) => {
            const pref = prefs.get(row.ticketKey)
            const open = decorated.find((task) => task.ticketKey === row.ticketKey && ['proposed', 'queued', 'running', 'waiting_user', 'waiting_cloud'].includes(task.status))
            const suggested = cards.get(row.ticketKey) ?? (application ? byApplication.get(application) : undefined)
            return {
              ...row,
              ...(issueTypeId && { issueTypeId }),
              ...(parentIssueTypeId && { parentIssueTypeId }),
              ...(slaText && { slaText }),
              ...(slaRemainingMs != null && { slaRemainingMs }),
              ...(auditState && { auditState }),
              ...(auditDate && { auditDate }),
              ...(application && { application }),
              ...(suggested && { suggestedRepositoryId: suggested }),
              ...(open && { openTask: { status: open.status, ...(open.agentId && { agent: agentList.find((agent) => agent.id === open.agentId)?.name }) } }),
              ...(pref?.rank != null && { rank: pref.rank }),
              dismissed: pref?.dismissedAtUpdated != null && pref.dismissedAtUpdated === row.jiraUpdated,
            }
          })
      })(),
      todero: todero.status(),
      estimates: estimator.list(),
      estimator: estimator.status(),
      intake,
      portalConfigs,
      agents: agentList,
      tasks: decorated,
      messages,
      templates,
      approvals,
      holds,
      deliveries: delivery?.list() ?? [],
      portals: [...names].map(([id, name]) => ({ id, name })),
    }
  }

  const say = (values: Partial<typeof agentMessages.$inferInsert> & { body: string; role: AgentMessage['role'] }) =>
    db.insert(agentMessages).values({ kind: 'text', createdAt: nowIso(), ...values }).run()

  const requireTask = (id: number) => {
    const task = db.select().from(agentTasks).where(eq(agentTasks.id, id)).get()
    return task ?? (() => { throw new HttpError(404, 'La tarea no existe.') })()
  }

  const parseRepository = (value: unknown) => {
    if (value === undefined || value === null) return null
    const id = parseInt0(value, 'repositoryId')
    if (!db.select().from(repositories).where(eq(repositories.id, id)).get()) invalid('repositoryId')
    return id
  }

  const parseTicketKey = (value: unknown) => {
    if (value === undefined || value === null || value === '') return null
    const key = parseText(value, 'ticketKey', 40).trim().toUpperCase()
    return ISSUE_KEY.test(key) ? key : invalid('ticketKey')
  }

  const applyAction = (task: TaskRow, action: string) => {
    const finish = (status: AgentTaskStatus) => {
      runner.stop(task.id)
      db.update(agentTasks).set({ status, finishedAt: nowIso() }).where(eq(agentTasks.id, task.id)).run()
    }

    if (action === 'cancel' && ['proposed', 'queued', 'running', 'waiting_user', 'waiting_cloud'].includes(task.status)) return finish('cancelled')
    if (action === 'take' && ['proposed', 'queued', 'running', 'waiting_user', 'waiting_cloud'].includes(task.status)) {
      finish('handed_off')
      return say({ role: 'system', kind: 'handoff', taskId: task.id, agentId: task.agentId, body: 'Johan tomó la tarea.' })
    }
    if (action === 'complete' && ['running', 'waiting_user', 'waiting_cloud', 'handed_off'].includes(task.status)) {
      finish('done')
      return awardTaskXp(db, task)
    }
    if (action === 'refresh' && task.status === 'waiting_cloud') return runner.refreshCloud(task.id)
    if (action === 'unapprove' && task.status === 'queued') {
      return db.update(agentTasks).set({ status: 'proposed', phase: 'Devuelto a por aprobar' }).where(eq(agentTasks.id, task.id)).run()
    }
    if (action === 'resume' && (task.status === 'waiting_user' || task.status === 'failed')) {
      return db.update(agentTasks).set({ status: 'queued', agentId: null, startedAt: null, error: null }).where(eq(agentTasks.id, task.id)).run()
    }
    throw new HttpError(409, 'Esa acción no aplica al estado actual de la tarea.')
  }

  const demoPortal = (index: number) => {
    const repos = db.select().from(repositories).orderBy(asc(repositories.id)).all()
    return repos.length ? repos[index % repos.length].id : null
  }

  const seedDemo = () => {
    if (db.select().from(agentTasks).where(like(agentTasks.ticketKey, `${DEMO_PREFIX}%`)).get()) throw new HttpError(409, 'Los datos de demostración ya existen.')
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
    const [arriero, baquiano, capataz] = db.select().from(agents).where(eq(agents.kind, 'lead')).orderBy(asc(agents.id)).all()
    const insert = (values: Partial<typeof agentTasks.$inferInsert> & { title: string; status: AgentTaskStatus; ticketKey: string }) =>
      db.insert(agentTasks).values({ source: 'demo', kind: 'code', priority: 0, collaborators: [], createdAt: ago(30), ...values }).returning().get()

    const first = insert({ title: 'Banner de inicio rechaza imágenes', status: 'running', ticketKey: `${DEMO_PREFIX}1`, repositoryId: demoPortal(0), agentId: arriero.id, collaborators: ['forja', 'trazo'], phase: 'Implementando el ajuste', startedAt: ago(6), priority: 1 })
    insert({ title: 'Descarga errónea de resultados', status: 'running', ticketKey: `${DEMO_PREFIX}2`, repositoryId: demoPortal(1), agentId: baquiano.id, collaborators: ['ensayo', 'centinela'], phase: 'Pruebas y revisión de caché', startedAt: ago(14) })
    const waiting = insert({ title: 'Landing page Finanzas al Día', status: 'waiting_user', ticketKey: `${DEMO_PREFIX}3`, repositoryId: demoPortal(2), agentId: capataz.id, collaborators: ['sabueso'], phase: 'Esperando tu decisión', startedAt: ago(22) })
    insert({ title: 'Ajuste del menú principal', status: 'queued', ticketKey: `${DEMO_PREFIX}4`, repositoryId: demoPortal(0), source: 'slack', createdAt: ago(9) })
    insert({ title: 'Alerta SLA: actualizar texto legal', status: 'queued', ticketKey: `${DEMO_PREFIX}5`, repositoryId: demoPortal(3), priority: 2, createdAt: ago(4) })
    insert({ title: 'Responder al cliente sobre cambio de medidas', status: 'queued', ticketKey: `${DEMO_PREFIX}6`, kind: 'client_followup', source: 'slack', createdAt: ago(2) })
    insert({ title: 'Ajuste del formulario de contacto', status: 'proposed', ticketKey: `${DEMO_PREFIX}9`, repositoryId: demoPortal(1), source: 'jira', phase: 'Nuevo en Jira · Abierto', createdAt: ago(1) })

    say({ role: 'agent', taskId: first.id, agentId: arriero.id, body: 'Encontré la causa en el componente del banner. Ya voy con el ajuste; en cuanto pase pruebas locales te aviso.' })
    say({ role: 'agent', taskId: waiting.id, agentId: capataz.id, kind: 'handoff', body: 'La landing pide un QR distinto al del ticket. ¿Uso el QR del adjunto de Slack o espero la confirmación del cliente?' })

    db.insert(releaseApprovals).values([
      { ticketKey: `${DEMO_PREFIX}7`, summary: 'Descarga de resultados corregida', stage: 'awaiting_client', repositoryId: demoPortal(1), stagingAt: ago(60 * 20) },
      { ticketKey: `${DEMO_PREFIX}8`, summary: 'Formulario de contacto: validación de teléfono', stage: 'approved_for_prod', repositoryId: demoPortal(0), stagingAt: ago(60 * 52), approvedAt: ago(60 * 3) },
    ]).run()
  }

  const clearDemo = () => {
    db.delete(agentTasks).where(like(agentTasks.ticketKey, `${DEMO_PREFIX}%`)).run()
    db.delete(releaseApprovals).where(like(releaseApprovals.ticketKey, `${DEMO_PREFIX}%`)).run()
  }

  return async (req: IncomingMessage, res: ServerResponse, pathname: string) => {
    const rest = pathname.slice(AGENTS_ROUTE.length).replace(/^\//, '')
    const method = req.method ?? 'GET'
    if (method !== 'GET') res.on('finish', () => runner.tick())

    if (!rest && method === 'GET') return sendJson(res, 200, overview())

    if (rest === 'estimates' && method === 'GET') return sendJson(res, 200, estimator.list())
    if (rest === 'estimates' && method === 'POST') {
      const estimate = estimator.record(parseEstimateInput(await parseBody(req)))
      return sendJson(res, 201, estimate)
    }
    if (rest === 'estimates/run' && method === 'POST') {
      const body = await parseBody(req)
      estimator.estimate(parseText(body.ticketKey, 'ticketKey', 60), parseInt0(body.repositoryId, 'repositoryId'))
      return sendJson(res, 200, overview())
    }
    const estimateBlock = rest.match(/^estimates\/([A-Za-z0-9_-]+)\/blocks$/)
    if (estimateBlock && method === 'PATCH') {
      const body = await parseBody(req)
      estimator.setBlock(estimateBlock[1].toUpperCase(), String(parseText(String(body.block ?? ''), 'block', 400)), body.status)
      return sendJson(res, 200, overview())
    }
    const estimateState = rest.match(/^estimates\/([A-Za-z0-9_-]+)\/state$/)
    if (estimateState && method === 'PATCH') {
      const body = await parseBody(req)
      estimator.setState(estimateState[1].toUpperCase(), body.state, body.note, body.reason, body.otherTicket)
      return sendJson(res, 200, overview())
    }
    const estimateAction = rest.match(/^estimates\/([A-Za-z0-9_-]+)\/(compare|publish-comparison)$/)
    if (estimateAction && method === 'POST') {
      const key = estimateAction[1].toUpperCase()
      if (estimateAction[2] === 'compare') estimator.compare(key)
      else await estimator.publishComparison(key)
      return sendJson(res, 200, overview())
    }
    const estimateSync = rest.match(/^estimates(?:\/([A-Za-z0-9_-]+))?\/sync$/)
    if (estimateSync && method === 'POST') {
      await estimator.sync(estimateSync[1]?.toUpperCase())
      return sendJson(res, 200, overview())
    }

    if (rest === 'ticket-config/options' && method === 'GET') {
      const options = await fetchConfigOptions(jiraEnv).catch((error: unknown) => {
        throw new HttpError(502, error instanceof Error ? error.message : 'No se pudieron leer las opciones de Jira.')
      })
      return sendJson(res, 200, options)
    }

    const portalConfig = rest.match(/^ticket-config\/(\d+)$/)
    if (portalConfig && method === 'PUT') {
      const body = await parseBody(req)
      const repositoryId = parseRepository(Number(portalConfig[1])) as number
      const values = {
        application: parseText(body.application, 'application', 200),
        customerAccount: parseText(body.customerAccount, 'customerAccount', 200),
        tempoAccountId: parseInt0(body.tempoAccountId, 'tempoAccountId'),
        tempoAccountName: parseText(body.tempoAccountName, 'tempoAccountName', 200),
        estimate: parseText(body.estimate ?? '2h', 'estimate', 20),
      }
      db.insert(portalTicketConfig).values({ repositoryId, ...values }).onConflictDoUpdate({ target: portalTicketConfig.repositoryId, set: values }).run()
      return sendJson(res, 200, overview())
    }

    const intakeApply = rest.match(/^intake\/([A-Za-z0-9_-]+)\/(apply|dismiss)$/)
    if (intakeApply && method === 'POST') {
      const key = intakeApply[1].toUpperCase()
      if (!db.select().from(ticketIntake).where(eq(ticketIntake.ticketKey, key)).get()) throw new HttpError(404, 'Ese ticket no está en recepción.')
      if (intakeApply[2] === 'dismiss') {
        db.update(ticketIntake).set({ stage: 'dismissed' }).where(eq(ticketIntake.ticketKey, key)).run()
        return sendJson(res, 200, overview())
      }
      const body = await parseBody(req)
      await applyIntake(db, jiraEnv, {
        ticketKey: key,
        repositoryId: parseRepository(body.repositoryId) ?? undefined,
        respond: body.respond === true,
        responseText: typeof body.responseText === 'string' ? body.responseText : undefined,
      }).catch((error: unknown) => {
        throw new HttpError(error instanceof IntakeError ? 409 : 502, error instanceof Error ? error.message : 'No se pudo aplicar la recepción.')
      })
      return sendJson(res, 200, overview())
    }

    const handOff = (key: string, repositoryId: number | null | undefined, createdAt?: string) => {
      const row = db.select().from(ticketWatch).where(eq(ticketWatch.ticketKey, key)).get()
      if (!row) throw new HttpError(404, `${key} no está en el tablero del Todero.`)
      const card = db.select().from(tickets).where(eq(tickets.key, key)).get()?.repositoryId
      const byApplication = row.application
        ? db.select().from(portalTicketConfig).all().find((config) => config.application === row.application)?.repositoryId
        : undefined
      const portal = repositoryId ?? card ?? byApplication
      if (!portal) throw new HttpError(409, `Elige el portal de ${key} antes de entregarlo.`)
      const result = enqueueTask(
        db,
        { source: 'manual', sourceRef: `todero:${key}:${Date.now()}`, kind: 'code', title: row.summary, ticketKey: key, repositoryId: portal, priority: 0, createdAt },
        { ignoreHistory: true },
      )
      if (!result.created) throw new HttpError(409, result.reason)
    }

    if (rest === 'watch/handoff-ranked' && method === 'POST') {
      const prefs = db.select().from(ticketWatchPrefs).all().filter((pref) => pref.rank != null)
      const dismissed = new Map(prefs.map((pref) => [pref.ticketKey, pref.dismissedAtUpdated]))
      const ranked = db
        .select()
        .from(ticketWatch)
        .all()
        .filter((row) => dismissed.has(row.ticketKey) && dismissed.get(row.ticketKey) !== row.jiraUpdated)
        .sort((a, b) => (prefs.find((p) => p.ticketKey === a.ticketKey)?.rank ?? 0) - (prefs.find((p) => p.ticketKey === b.ticketKey)?.rank ?? 0))
      const base = Date.now()
      const skipped: string[] = []
      ranked.forEach((row, index) => {
        try {
          handOff(row.ticketKey, undefined, new Date(base + index).toISOString())
        } catch (error) {
          skipped.push(`${row.ticketKey}: ${error instanceof Error ? error.message : 'no se pudo'}`)
        }
      })
      if (skipped.length) {
        db.insert(agentMessages).values({ role: 'agent', kind: 'text', body: `Entrega en orden: no pude encolar\n${skipped.join('\n')}`, createdAt: nowIso() }).run()
      }
      return sendJson(res, 200, overview())
    }

    const handOffOne = rest.match(/^watch\/([A-Za-z0-9_-]+)\/handoff$/)
    if (handOffOne && method === 'POST') {
      const body = await parseBody(req)
      handOff(handOffOne[1].toUpperCase(), parseRepository(body.repositoryId))
      return sendJson(res, 200, overview())
    }

    const watchPref = rest.match(/^watch\/([A-Za-z0-9_-]+)$/)
    if (watchPref && method === 'PATCH') {
      const key = watchPref[1].toUpperCase()
      const row = db.select().from(ticketWatch).where(eq(ticketWatch.ticketKey, key)).get()
      if (!row) throw new HttpError(404, 'Ese ticket no está en el tablero del Todero.')
      const body = await parseBody(req)
      const patch: Partial<typeof ticketWatchPrefs.$inferInsert> = {}
      if (body.dismiss === true) patch.dismissedAtUpdated = row.jiraUpdated
      if (body.restore === true) patch.dismissedAtUpdated = null
      if (body.rank !== undefined) {
        if (body.rank === null) patch.rank = null
        else {
          const rank = parseInt0(body.rank, 'rank')
          if (rank < 1 || rank > 999) invalid('rank')
          patch.rank = rank
        }
      }
      db.insert(ticketWatchPrefs).values({ ticketKey: key, ...patch }).onConflictDoUpdate({ target: ticketWatchPrefs.ticketKey, set: patch }).run()
      return sendJson(res, 200, overview())
    }

    if (rest === 'todero/run' && method === 'POST') {
      void todero.sweep()
      await new Promise((resolve) => setTimeout(resolve, 150))
      return sendJson(res, 200, overview())
    }

    if (rest === 'runner/enabled' && method === 'PUT') {
      const body = await parseBody(req)
      if (typeof body.enabled !== 'boolean') invalid('enabled')
      runner.setEnabled(body.enabled as boolean)
      return sendJson(res, 200, overview())
    }

    if (rest === 'ingest/run' && method === 'POST') {
      await ingest.runNow()
      return sendJson(res, 200, overview())
    }

    if (rest === 'ingest/enabled' && method === 'PUT') {
      const body = await parseBody(req)
      if (typeof body.enabled !== 'boolean') invalid('enabled')
      ingest.setEnabled(body.enabled as boolean)
      return sendJson(res, 200, overview())
    }

    if (rest === 'ingest/ticket' && method === 'POST') {
      const body = await parseBody(req)
      const keys = [...new Set((parseText(body.ticket, 'ticket', 2000).match(TICKET_KEYS) ?? []).map((key) => key.toUpperCase()))]
      if (!keys.length || keys.length > MAX_PASTED_KEYS) invalid('ticket')
      const repositoryId = parseRepository(body.repositoryId)
      const skipped: string[] = []
      for (const key of keys) {
        try {
          const triage = await fetchIssueTriage(jiraEnv, key)
          const owner = triage.assignedToMe ? 'asignado a ti' : triage.assignee ? `asignado a ${triage.assignee}, no a ti` : 'sin asignar en Jira'
          const result = enqueueTask(
            db,
            {
              source: 'manual',
              sourceRef: `manual:${key}:${Date.now()}`,
              kind: 'code',
              title: triage.summary,
              ticketKey: key,
              repositoryId,
              priority: body.urgent === true ? 1 : 0,
              status: 'proposed',
              phase: `Agregado a mano · ${triage.status} · ${owner}`,
            },
            { ignoreHistory: true },
          )
          if (!result.created) skipped.push(result.reason)
        } catch (error) {
          skipped.push(`${key}: ${error instanceof Error ? error.message : 'no se pudo leer en Jira'}`)
        }
      }
      if (skipped.length === keys.length) throw new HttpError(409, skipped.join('\n'))
      if (skipped.length) say({ role: 'agent', kind: 'handoff', body: `No agregué a por aprobar:\n${skipped.join('\n')}` })
      return sendJson(res, 200, overview())
    }

    if (rest === 'tasks/approve' && method === 'POST') {
      const body = await parseBody(req)
      const ids = Array.isArray(body.ids) ? body.ids.map((id) => parseInt0(id, 'ids')) : invalid('ids')
      if (!ids.length) invalid('ids')
      const { approved, skipped } = approveTasks(db, ids)
      for (const task of approved) {
        if (!task.ticketKey) continue
        if (ensureIntake(db, { ticketKey: task.ticketKey, summary: task.title, source: task.source, repositoryId: task.repositoryId })) {
          await receiveAutomatically(db, jiraEnv, task.ticketKey)
        }
      }
      if (skipped.length) say({ role: 'agent', kind: 'handoff', body: `No pasé a ejecución:\n${skipped.join('\n')}` })
      if (approved.length && !runner.enabled()) {
        say({ role: 'agent', kind: 'handoff', body: `Aprobé ${approved.map((task) => task.ticketKey ?? task.title).join(', ')}. Arrancan cuando enciendas «Ejecutar los aprobados».` })
      }
      return sendJson(res, 200, overview())
    }

    if (rest === 'tasks' && method === 'POST') {
      const body = await parseBody(req)
      const kind = (body.kind ?? 'code') as AgentTaskKind
      if (!TASK_KINDS.includes(kind)) invalid('kind')
      const priority = body.priority === undefined ? 0 : parseInt0(body.priority, 'priority')
      db.insert(agentTasks).values({
        source: 'manual',
        kind,
        title: parseText(body.title, 'title', MAX_TITLE).trim(),
        ticketKey: parseTicketKey(body.ticketKey),
        repositoryId: parseRepository(body.repositoryId),
        priority: Math.min(Math.max(priority, 0), 2),
        status: 'proposed',
        phase: 'Agregada a mano',
        collaborators: [],
        createdAt: nowIso(),
      }).run()
      return sendJson(res, 200, overview())
    }

    const deliveryAction = rest.match(/^tasks\/(\d+)\/delivery\/(plan|confirm|promote)$/)
    if (deliveryAction && method === 'POST') {
      if (!delivery) throw new HttpError(501, 'La entrega no está configurada en este servidor.')
      const taskId = requireTask(Number(deliveryAction[1])).id
      const body = await parseBody(req)
      if (deliveryAction[2] === 'plan') await delivery.plan(taskId)
      else if (deliveryAction[2] === 'confirm') await delivery.confirm(taskId, parseText(body.hash, 'hash', 64), parseText(body.message, 'message', 2000))
      else await delivery.promote(taskId)
      return sendJson(res, 200, overview())
    }

    const taskAction = rest.match(/^tasks\/(\d+)$/)
    if (taskAction && method === 'PATCH') {
      const body = await parseBody(req)
      if (body.action === 'set_portal') {
        const target = requireTask(Number(taskAction[1]))
        if (!['proposed', 'queued', 'waiting_user'].includes(target.status)) throw new HttpError(409, 'Solo se cambia el portal de tareas por aprobar, en cola o en espera.')
        db.update(agentTasks).set({ repositoryId: parseRepository(body.repositoryId) }).where(eq(agentTasks.id, target.id)).run()
        return sendJson(res, 200, overview())
      }
      applyAction(requireTask(Number(taskAction[1])), parseText(body.action, 'action', 20))
      return sendJson(res, 200, overview())
    }

    if (rest === 'messages' && method === 'POST') {
      const body = await parseBody(req)
      const taskId = body.taskId === undefined || body.taskId === null ? null : parseInt0(body.taskId, 'taskId')
      const task = taskId ? requireTask(taskId) : undefined
      say({ role: 'user', body: parseText(body.body, 'body'), taskId, agentId: task?.agentId ?? null })
      if (task?.status === 'waiting_user') applyAction(task, 'resume')
      return sendJson(res, 200, overview())
    }

    if (rest === 'messages/read' && method === 'POST') {
      db.update(agentMessages).set({ readAt: nowIso() }).where(eq(agentMessages.role, 'agent')).run()
      return sendJson(res, 200, overview())
    }

    const template = rest.match(/^templates\/([a-z0-9-]+)$/)
    if (template && method === 'PUT') {
      const body = await parseBody(req)
      const saved = db.update(messageTemplates)
        .set({ title: parseText(body.title, 'title', MAX_TITLE), body: parseText(body.body, 'body'), updatedAt: nowIso() })
        .where(eq(messageTemplates.slug, template[1]))
        .returning()
        .get()
      if (!saved) throw new HttpError(404, 'La plantilla no existe.')
      return sendJson(res, 200, overview())
    }

    if (rest === 'approvals' && method === 'POST') {
      const body = await parseBody(req)
      const key = parseTicketKey(body.ticketKey) ?? invalid('ticketKey')
      if (db.select().from(releaseApprovals).where(eq(releaseApprovals.ticketKey, key)).get()) throw new HttpError(409, `${key} ya está en el tablero.`)
      db.insert(releaseApprovals).values({
        ticketKey: key,
        summary: parseText(body.summary, 'summary', MAX_TITLE).trim(),
        repositoryId: parseRepository(body.repositoryId),
        stage: 'awaiting_client',
        stagingAt: nowIso(),
      }).run()
      return sendJson(res, 200, overview())
    }

    const approval = rest.match(/^approvals\/([A-Za-z0-9-]+)$/)
    if (approval && method === 'PATCH') {
      const body = await parseBody(req)
      const stage = body.stage as ApprovalStage
      if (!STAGES.includes(stage)) invalid('stage')
      const saved = db.update(releaseApprovals)
        .set({
          stage,
          approvedAt: stage === 'approved_for_prod' ? nowIso() : null,
          ...(body.note !== undefined && { note: parseText(body.note, 'note', 500) }),
        })
        .where(eq(releaseApprovals.ticketKey, approval[1].toUpperCase()))
        .returning()
        .get()
      if (!saved) throw new HttpError(404, 'El ticket no está en el tablero.')
      return sendJson(res, 200, overview())
    }
    if (approval && method === 'DELETE') {
      db.delete(releaseApprovals).where(eq(releaseApprovals.ticketKey, approval[1].toUpperCase())).run()
      return sendJson(res, 200, overview())
    }

    const hold = rest.match(/^holds\/(\d+)$/)
    if (hold && method === 'PUT') {
      const repositoryId = parseRepository(Number(hold[1])) as number
      db.insert(portalHolds).values({ repositoryId, since: nowIso() }).onConflictDoNothing().run()
      return sendJson(res, 200, overview())
    }
    if (hold && method === 'DELETE') {
      db.delete(portalHolds).where(eq(portalHolds.repositoryId, Number(hold[1]))).run()
      return sendJson(res, 200, overview())
    }

    if (rest === 'demo' && method === 'POST') {
      seedDemo()
      return sendJson(res, 200, overview())
    }
    if (rest === 'demo' && method === 'DELETE') {
      clearDemo()
      return sendJson(res, 200, overview())
    }

    throw new HttpError(404, 'Ruta no encontrada.')
  }
}
