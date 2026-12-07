import { and, eq } from 'drizzle-orm'
import type { AgentTaskSource, TicketConfigOptions } from '../src/types/agents.ts'
import type { Db } from './db/client.ts'
import { agentMessages, agentTasks, portalTicketConfig, repositories, ticketIntake, tickets } from './db/schema.ts'
import { createJiraContext, type JiraContext, type JiraEnv } from './jira-api.ts'

const FIELD_APPLICATION = 'customfield_10484'
const FIELD_CUSTOMER_ACCOUNT = 'customfield_11426'
const FIELD_TEMPO_ACCOUNT = 'customfield_10307'
const PREVENTIVE_PROJECT = /^PSE-\d+$/i
const OPTIONS_TTL_MS = 60 * 60_000
const TEMPO_BASE_URL = 'https://api.tempo.io/4'

const MISSING_ENV = 'Faltan JIRA_BASE_URL, JIRA_EMAIL o JIRA_API_TOKEN en el .env de la raíz del proyecto.'

interface PortalSeed {
  application: string
  customerAccount: string
  tempoAccountId: number
  tempoAccountName: string
}

const PORTAL_SEEDS: Record<string, PortalSeed> = {
  fsfb: { application: 'Fundación Santa Fe - Principal', customerAccount: 'Fundación Santa Fe de Bogotá', tempoAccountId: 10, tempoAccountName: 'FSFB - Principal Prev' },
  redsalud: { application: 'RedSalud', customerAccount: 'RedSalud', tempoAccountId: 3, tempoAccountName: 'REDSALUD - Prev' },
  unisabana: { application: 'Universidad de la Sabana - Principal', customerAccount: 'Universidad de la Sabana', tempoAccountId: 7, tempoAccountName: 'USABANA - Principal Prev' },
  'unisabana-campus-virtual': { application: 'Universidad de la Sabana - Campus', customerAccount: 'Universidad de la Sabana', tempoAccountId: 8, tempoAccountName: 'USABANA - Campus Virtual Prev' },
  'unisabana-360': { application: 'Universidad de la Sabana - Unisabana 360', customerAccount: 'Universidad de la Sabana', tempoAccountId: 9, tempoAccountName: 'USABANA - 360 Prev' },
  'unbosque-portal': { application: 'Universidad el Bosque - Principal', customerAccount: 'Universidad el Bosque', tempoAccountId: 6, tempoAccountName: 'UNBOSQUE - Prev' },
  'unbosque-biblioteca': { application: 'Universidad el Bosque - Biblioteca', customerAccount: 'Universidad el Bosque', tempoAccountId: 6, tempoAccountName: 'UNBOSQUE - Prev' },
}

export const seedPortalConfigs = (db: Db) => {
  for (const repository of db.select().from(repositories).all()) {
    const seed = PORTAL_SEEDS[repository.name]
    if (seed) db.insert(portalTicketConfig).values({ repositoryId: repository.id, ...seed, estimate: '2h' }).onConflictDoNothing().run()
  }
}

export const ensureIntake = (
  db: Db,
  input: { ticketKey: string; summary: string; source: AgentTaskSource; repositoryId?: number | null },
) => {
  if (!PREVENTIVE_PROJECT.test(input.ticketKey)) return false
  const repositoryId =
    input.repositoryId ?? db.select().from(tickets).where(eq(tickets.key, input.ticketKey)).get()?.repositoryId ?? null
  const result = db
    .insert(ticketIntake)
    .values({
      ticketKey: input.ticketKey,
      summary: input.summary.slice(0, 300),
      source: input.source,
      repositoryId,
      stage: 'pending',
      createdAt: new Date().toISOString(),
    })
    .onConflictDoNothing()
    .run()
  return result.changes > 0
}

class IntakeError extends Error {}

const requireContext = (env: JiraEnv): JiraContext => {
  const context = createJiraContext(env)
  if (!context) throw new IntakeError(MISSING_ENV)
  return context
}

const request = async (context: JiraContext, path: string, init?: RequestInit) => {
  const response = await fetch(`${context.baseUrl}${path}`, {
    ...init,
    headers: { ...context.headers, ...(init?.body ? { 'Content-Type': 'application/json' } : {}) },
  })
  if (response.ok) return response.status === 204 ? null : ((await response.json().catch(() => null)) as unknown)
  const detail = (await response.json().catch(() => null)) as { errors?: Record<string, string>; errorMessages?: string[] } | null
  const message = [...(detail?.errorMessages ?? []), ...Object.values(detail?.errors ?? {})].join('; ')
  throw new IntakeError(`Jira ${response.status}${message ? `: ${message}` : ''}`)
}

interface TicketState {
  status: string
  application?: string
  customerAccount?: string
  tempoAccount?: string
  estimateSeconds: number
  assigneeId?: string
}

const readState = async (context: JiraContext, key: string): Promise<TicketState> => {
  const issue = (await request(
    context,
    `/rest/api/3/issue/${key}?fields=status,assignee,timeoriginalestimate,${FIELD_APPLICATION},${FIELD_CUSTOMER_ACCOUNT},${FIELD_TEMPO_ACCOUNT}`,
  )) as { fields: Record<string, { value?: string; name?: string; accountId?: string } | number | null | undefined> }
  const field = (id: string) => issue.fields[id] as { value?: string; name?: string; accountId?: string } | null | undefined
  return {
    status: field('status')?.name ?? '',
    application: field(FIELD_APPLICATION)?.value,
    customerAccount: field(FIELD_CUSTOMER_ACCOUNT)?.value,
    tempoAccount: field(FIELD_TEMPO_ACCOUNT)?.value,
    estimateSeconds: Number(issue.fields.timeoriginalestimate ?? 0),
    assigneeId: field('assignee')?.accountId,
  }
}

const setField = (context: JiraContext, key: string, fields: Record<string, unknown>) =>
  request(context, `/rest/api/3/issue/${key}?notifyUsers=false`, { method: 'PUT', body: JSON.stringify({ fields }) })

const setTempoAccount = async (context: JiraContext, key: string, id: number) => {
  const shapes: unknown[] = [{ id }, { id: String(id) }, { id: String(id), value: String(id) }]
  let lastError = ''
  for (const shape of shapes) {
    try {
      await setField(context, key, { [FIELD_TEMPO_ACCOUNT]: shape })
      return
    } catch (error) {
      lastError = error instanceof Error ? error.message : 'error'
    }
  }
  throw new IntakeError(lastError)
}

let optionsCache: { at: number; value: TicketConfigOptions } | undefined

export const fetchConfigOptions = async (env: JiraEnv): Promise<TicketConfigOptions> => {
  if (optionsCache && Date.now() - optionsCache.at < OPTIONS_TTL_MS) return optionsCache.value
  const context = requireContext(env)

  const search = (await request(context, '/rest/api/3/search/jql', {
    method: 'POST',
    body: JSON.stringify({ jql: 'project = PSE ORDER BY created DESC', fields: ['summary'], maxResults: 1 }),
  })) as { issues: Array<{ key: string }> }
  const sample = search.issues[0]?.key
  if (!sample) throw new IntakeError('No encontré tickets PSE para leer las opciones de los campos.')

  const meta = (await request(context, `/rest/api/3/issue/${sample}/editmeta`)) as {
    fields: Record<string, { allowedValues?: Array<{ value?: string }> }>
  }
  const values = (id: string) => (meta.fields[id]?.allowedValues ?? []).map((item) => item.value ?? '').filter(Boolean)

  const tempoToken = env.TEMPO_API_TOKEN
  let tempoAccounts: TicketConfigOptions['tempoAccounts'] = []
  if (tempoToken) {
    const response = await fetch(`${TEMPO_BASE_URL}/accounts?limit=200`, { headers: { Authorization: `Bearer ${tempoToken}`, Accept: 'application/json' } })
    if (response.ok) {
      const data = (await response.json()) as { results?: Array<{ id: number; name: string; status: string; category?: { name?: string } }> }
      tempoAccounts = (data.results ?? [])
        .filter((account) => account.status === 'OPEN' && account.category?.name === 'Soporte Preventivo')
        .map((account) => ({ id: account.id, name: account.name }))
    }
  }

  const value = { applications: values(FIELD_APPLICATION), customerAccounts: values(FIELD_CUSTOMER_ACCOUNT), tempoAccounts }
  optionsCache = { at: Date.now(), value }
  return value
}

export interface ApplyInput {
  ticketKey: string
  repositoryId: number
  respond: boolean
  responseText?: string
}

export const applyIntake = async (db: Db, env: JiraEnv, input: ApplyInput) => {
  const config = db.select().from(portalTicketConfig).where(eq(portalTicketConfig.repositoryId, input.repositoryId)).get()
  if (!config) throw new IntakeError('Este portal no tiene la configuración del ticket. Complétala abajo antes de continuar.')
  const context = requireContext(env)
  const lines: string[] = []

  let responseUrl: string | undefined
  if (input.respond) {
    const text = input.responseText?.trim()
    if (!text) throw new IntakeError('Falta el texto de la primera respuesta.')
    const comment = (await request(context, `/rest/servicedeskapi/request/${input.ticketKey}/comment`, {
      method: 'POST',
      body: JSON.stringify({ body: text, public: true }),
    })) as { id?: string } | null
    responseUrl = comment?.id ? `${context.baseUrl}/browse/${input.ticketKey}?focusedCommentId=${comment.id}` : undefined
    lines.push('Primera respuesta pública publicada.')
  }

  const before = await readState(context, input.ticketKey)
  const me = ((await request(context, '/rest/api/3/myself')) as { accountId: string }).accountId
  const attempt = async (label: string, task: () => Promise<unknown>) => {
    try {
      await task()
      lines.push(`${label}: aplicado`)
    } catch (error) {
      lines.push(`${label}: FALLÓ (${error instanceof Error ? error.message : 'error'})`)
    }
  }

  await attempt(`Cliente (Aplicación) = ${config.application}`, () =>
    setField(context, input.ticketKey, { [FIELD_APPLICATION]: { value: config.application } }))
  await attempt(`Cliente (Cuenta) = ${config.customerAccount}`, () =>
    setField(context, input.ticketKey, { [FIELD_CUSTOMER_ACCOUNT]: { value: config.customerAccount } }))
  await attempt(`Account = ${config.tempoAccountName}`, () => setTempoAccount(context, input.ticketKey, config.tempoAccountId))
  if (before.estimateSeconds > 0) lines.push(`Estimación original: ya tenía ${before.estimateSeconds / 3600} h, la dejé`)
  else {
    await attempt(`Estimación original = ${config.estimate}`, () =>
      setField(context, input.ticketKey, { timetracking: { originalEstimate: config.estimate } }))
  }
  if (before.assigneeId === me) lines.push('Persona asignada: ya eras tú')
  else await attempt('Persona asignada = tú', () => setField(context, input.ticketKey, { assignee: { accountId: me } }))

  const after = await readState(context, input.ticketKey)
  const mismatches = [
    after.application !== config.application && 'Cliente (Aplicación)',
    after.customerAccount !== config.customerAccount && 'Cliente (Cuenta)',
    after.tempoAccount !== config.tempoAccountName && 'Account',
    after.estimateSeconds <= 0 && 'Estimación original',
    after.assigneeId !== me && 'Persona asignada',
  ].filter(Boolean)
  lines.push(mismatches.length ? `Verificación: NO coincide ${mismatches.join(', ')}` : 'Verificación en Jira: los 5 campos coinciden.')

  const report = lines.join('\n')
  const ok = mismatches.length === 0
  db.update(ticketIntake)
    .set({
      stage: ok ? 'done' : 'pending',
      repositoryId: input.repositoryId,
      report,
      error: ok ? null : 'Quedaron campos sin aplicar; revisa el reporte y reintenta.',
      doneAt: ok ? new Date().toISOString() : null,
      ...(responseUrl && { responseUrl }),
    })
    .where(eq(ticketIntake.ticketKey, input.ticketKey))
    .run()

  db.update(agentTasks)
    .set({ repositoryId: input.repositoryId })
    .where(and(eq(agentTasks.ticketKey, input.ticketKey), eq(agentTasks.status, 'queued')))
    .run()
  db.insert(agentMessages)
    .values({ role: 'agent', kind: 'text', body: `${input.ticketKey}: recepción ${ok ? 'completa' : 'incompleta'}\n${report}`, createdAt: new Date().toISOString() })
    .run()
  return { ok, report }
}

export { IntakeError }
