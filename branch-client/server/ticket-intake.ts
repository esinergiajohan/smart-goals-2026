import { and, eq } from 'drizzle-orm'
import type { AgentTaskSource, TicketConfigOptions } from '../src/types/agents.ts'
import type { Db } from './db/client.ts'
import { agentMessages, agentTasks, messageTemplates, portalTicketConfig, repositories, ticketIntake, tickets } from './db/schema.ts'
import { createJiraContext, transitionIssue, type JiraContext, type JiraEnv } from './jira-api.ts'
import { fillTemplate, greeting } from '../src/utils/agents.ts'

const FIELD_APPLICATION = 'customfield_10484'
const FIELD_CUSTOMER_ACCOUNT = 'customfield_11426'
const FIELD_TEMPO_ACCOUNT = 'customfield_10307'
const PREVENTIVE_PROJECT = /^PSE-\d+$/i
const STARTABLE_STATUS = /^(abiert|reabiert|open|reopened)/i
const START_TRANSITION = /agente inicia a trabajar/i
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
  tempoAccountId?: number
  estimateSeconds: number
  assigneeId?: string
}

const readState = async (context: JiraContext, key: string): Promise<TicketState> => {
  const issue = (await request(
    context,
    `/rest/api/3/issue/${key}?fields=status,assignee,timeoriginalestimate,${FIELD_APPLICATION},${FIELD_CUSTOMER_ACCOUNT},${FIELD_TEMPO_ACCOUNT}`,
  )) as { fields: Record<string, { id?: number | string; value?: string; name?: string; accountId?: string } | number | null | undefined> }
  const field = (id: string) => issue.fields[id] as { id?: number | string; value?: string; name?: string; accountId?: string } | null | undefined
  const tempo = field(FIELD_TEMPO_ACCOUNT)
  return {
    status: field('status')?.name ?? '',
    application: field(FIELD_APPLICATION)?.value,
    customerAccount: field(FIELD_CUSTOMER_ACCOUNT)?.value,
    tempoAccount: tempo?.value,
    tempoAccountId: tempo?.id === undefined ? undefined : Number(tempo.id),
    estimateSeconds: Number(issue.fields.timeoriginalestimate ?? 0),
    assigneeId: field('assignee')?.accountId,
  }
}

const setField = (context: JiraContext, key: string, fields: Record<string, unknown>) =>
  request(context, `/rest/api/3/issue/${key}`, { method: 'PUT', body: JSON.stringify({ fields }) })

const setTempoAccount = async (context: JiraContext, key: string, id: number) => {
  const shapes: unknown[] = [id, { id }, { id: String(id) }]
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
  repositoryId?: number
  respond: boolean
  responseText?: string
}

export const portalForApplication = (db: Db, application: string) =>
  db.select().from(portalTicketConfig).all().find((config) => config.application === application)

const portalName = (db: Db, repositoryId: number) =>
  db.select().from(repositories).where(eq(repositories.id, repositoryId)).get()?.name ?? `portal ${repositoryId}`

export const firstResponseText = (db: Db) => {
  const template = db.select().from(messageTemplates).all().find((row) => row.stage === 'first_response')
  return template ? fillTemplate(template.body, { saludo: greeting() }).trim() : ''
}

interface JiraCommentMeta {
  author?: { accountId?: string }
  jsdPublic?: boolean
  properties?: Array<{ key: string; value?: { internal?: boolean } }>
}

const hasPublicReplyFrom = async (context: JiraContext, key: string, accountId: string) => {
  const page = (await request(context, `/rest/api/3/issue/${key}/comment?expand=properties&maxResults=100`)) as { comments?: JiraCommentMeta[] }
  return (page.comments ?? []).some((comment) => {
    if (comment.author?.accountId !== accountId) return false
    const internal = comment.properties?.some((property) => property.key === 'sd.public.comment' && property.value?.internal === true)
    return comment.jsdPublic ?? !internal
  })
}

const firstResponseMet = async (context: JiraContext, key: string) => {
  const page = (await request(context, `/rest/servicedeskapi/request/${key}/sla`)) as { values?: { name?: string; completedCycles?: unknown[] }[] } | null
  return (page?.values ?? []).some((sla) => /primera respuesta|first response/i.test(sla.name ?? '') && (sla.completedCycles?.length ?? 0) > 0)
}

const isCustomerRequest = async (context: JiraContext, key: string) =>
  (await fetch(`${context.baseUrl}/rest/servicedeskapi/request/${key}`, { headers: context.headers })).ok

export const applyIntake = async (db: Db, env: JiraEnv, input: ApplyInput) => {
  const context = requireContext(env)
  const key = input.ticketKey
  const before = await readState(context, key)

  const byApplication = before.application ? portalForApplication(db, before.application) : undefined
  const chosen = input.repositoryId
    ? db.select().from(portalTicketConfig).where(eq(portalTicketConfig.repositoryId, input.repositoryId)).get()
    : undefined
  if (input.repositoryId && !chosen) throw new IntakeError('Este portal no tiene la configuración del ticket. Complétala abajo antes de continuar.')
  if (before.application && !byApplication) {
    throw new IntakeError(`Ningún portal tiene configurada la aplicación «${before.application}». Configúrala abajo y reintenta.`)
  }
  if (byApplication && chosen && byApplication.repositoryId !== chosen.repositoryId) {
    throw new IntakeError(
      `El ticket dice Cliente (Aplicación) = «${before.application}», que es el portal ${portalName(db, byApplication.repositoryId)}. No sobrescribo el dato del cliente: elige ese portal o corrige la aplicación en Jira.`,
    )
  }
  const config = byApplication ?? chosen
  if (!config) throw new IntakeError('El ticket no tiene Cliente (Aplicación): elige el portal para completarlo.')

  const me = ((await request(context, '/rest/api/3/myself')) as { accountId: string }).accountId
  const lines: string[] = [
    byApplication
      ? `1. Sitio: ${portalName(db, config.repositoryId)} (por Cliente (Aplicación) = ${config.application})`
      : `1. Sitio: ${portalName(db, config.repositoryId)} (elegido a mano; el ticket no traía aplicación)`,
  ]
  const attempt = async (label: string, task: () => Promise<unknown>) => {
    try {
      await task()
      lines.push(`${label}: aplicado`)
    } catch (error) {
      lines.push(`${label}: FALLÓ (${error instanceof Error ? error.message : 'error'})`)
    }
  }

  if (!before.application) {
    await attempt(`   Cliente (Aplicación) = ${config.application}`, () => setField(context, key, { [FIELD_APPLICATION]: { value: config.application } }))
  }
  if (!before.customerAccount) {
    await attempt(`   Cliente (Cuenta) = ${config.customerAccount}`, () =>
      setField(context, key, { [FIELD_CUSTOMER_ACCOUNT]: { value: config.customerAccount } }))
  } else if (before.customerAccount !== config.customerAccount) {
    lines.push(`   Cliente (Cuenta): tiene «${before.customerAccount}» y debería ser «${config.customerAccount}». No lo cambio: revísalo.`)
  }

  if (before.tempoAccountId === config.tempoAccountId) lines.push(`2. Account: ya era ${config.tempoAccountName}`)
  else if (before.tempoAccountId !== undefined) {
    lines.push(`2. Account: tiene «${before.tempoAccount}» y debería ser «${config.tempoAccountName}». No lo cambio: revísalo.`)
  } else await attempt(`2. Account = ${config.tempoAccountName}`, () => setTempoAccount(context, key, config.tempoAccountId))

  if (before.estimateSeconds > 0) lines.push(`   Estimación original: ya tenía ${before.estimateSeconds / 3600} h, la dejé`)
  else await attempt(`   Estimación original = ${config.estimate}`, () => setField(context, key, { timetracking: { originalEstimate: config.estimate } }))
  if (before.assigneeId === me) lines.push('   Persona asignada: ya eras tú')
  else await attempt('   Persona asignada = tú', () => setField(context, key, { assignee: { accountId: me } }))

  let responseUrl: string | undefined
  const isNew = STARTABLE_STATUS.test(before.status)
  const customerRequest = input.respond && isNew ? await isCustomerRequest(context, key) : true
  const expectReply = input.respond && isNew && customerRequest
  if (input.respond && !isNew) lines.push(`3. Mensaje al cliente: el ticket ya está en «${before.status}», no publico la primera respuesta`)
  else if (input.respond && !customerRequest) lines.push('3. Mensaje al cliente: no aplica, es una subtarea interna sin solicitud del cliente en el portal')
  else if (input.respond) {
    if (await hasPublicReplyFrom(context, key, me)) lines.push('3. Mensaje al cliente: ya tenía una respuesta tuya pública, no publico otra')
    else if (await firstResponseMet(context, key)) lines.push('3. Mensaje al cliente: el SLA de primera respuesta ya está cumplido, no publico otra')
    else {
      const text = input.responseText?.trim() || firstResponseText(db)
      if (!text) lines.push('3. Mensaje al cliente: FALLÓ (no hay plantilla de primera respuesta)')
      else {
        await attempt('3. Mensaje al cliente (público)', async () => {
          const comment = (await request(context, `/rest/servicedeskapi/request/${key}/comment`, {
            method: 'POST',
            body: JSON.stringify({ body: text, public: true }),
          })) as { id?: string } | null
          responseUrl = comment?.id ? `${context.baseUrl}/browse/${key}?focusedCommentId=${comment.id}` : undefined
        })
      }
    }
  } else lines.push('3. Mensaje al cliente: omitido (solo configurar)')

  if (!isNew) lines.push(`4. Estado: ya estaba en «${before.status}», no lo toco`)
  else {
    await attempt('4. Estado → En curso', async () => {
      const moved = await transitionIssue(env, key, START_TRANSITION)
      if (!moved) throw new Error('no está disponible la transición «Agente inicia a trabajar»')
    })
  }

  const after = await readState(context, key)
  const mismatches = [
    after.application !== config.application && 'Cliente (Aplicación)',
    after.customerAccount !== config.customerAccount && 'Cliente (Cuenta)',
    after.tempoAccountId !== config.tempoAccountId && 'Account',
    after.estimateSeconds <= 0 && 'Estimación original',
    after.assigneeId !== me && 'Persona asignada',
    expectReply && !(await hasPublicReplyFrom(context, key, me)) && 'Mensaje al cliente',
    STARTABLE_STATUS.test(after.status) && 'Estado',
  ].filter(Boolean)
  lines.push(mismatches.length ? `Verificación en Jira: NO coincide ${mismatches.join(', ')}` : `Verificación en Jira: todo en orden (estado «${after.status}»).`)

  const report = lines.join('\n')
  const ok = mismatches.length === 0
  db.update(ticketIntake)
    .set({
      stage: ok ? 'done' : 'pending',
      repositoryId: config.repositoryId,
      report,
      error: ok ? null : 'Quedó algo sin aplicar o distinto de lo esperado; revisa el reporte.',
      doneAt: ok ? new Date().toISOString() : null,
      ...(responseUrl && { responseUrl }),
    })
    .where(eq(ticketIntake.ticketKey, key))
    .run()

  db.update(agentTasks)
    .set({ repositoryId: config.repositoryId })
    .where(and(eq(agentTasks.ticketKey, key), eq(agentTasks.status, 'queued')))
    .run()
  db.insert(agentMessages)
    .values({ role: 'agent', kind: 'text', body: `${key}: recepción ${ok ? 'completa' : 'incompleta'}\n${report}`, createdAt: new Date().toISOString() })
    .run()
  return { ok, report }
}

export const receiveAutomatically = async (db: Db, env: JiraEnv, ticketKey: string) => {
  const row = db.select().from(ticketIntake).where(eq(ticketIntake.ticketKey, ticketKey)).get()
  if (!row || row.stage !== 'pending') return
  try {
    await applyIntake(db, env, { ticketKey, respond: true })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'No se pudo recibir el ticket.'
    db.update(ticketIntake).set({ error: message }).where(eq(ticketIntake.ticketKey, ticketKey)).run()
    db.insert(agentMessages)
      .values({ role: 'agent', kind: 'handoff', body: `Portero no pudo recibir ${ticketKey}: ${message}`, createdAt: new Date().toISOString() })
      .run()
  }
}

export { IntakeError }
