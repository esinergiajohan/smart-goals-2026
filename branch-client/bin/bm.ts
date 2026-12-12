import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import type { JiraTicket, TicketBranches, TrackedTicket } from '../src/types/jira.ts'
import { readFileSync } from 'node:fs'
import type { AgentsOverview, EstimateComparison, TicketEstimate } from '../src/types/agents.ts'
import type { Plan } from '../src/types/plan.ts'
import type { Delivery, DeliveryMetrics } from '../src/types/pullRequest.ts'
import type { ReleaseGraph, ReleaseGroup } from '../src/types/release.ts'
import type { Repository, Review } from '../src/types/review.ts'
import { mixedBranches, releaseFamily } from '../src/utils/releases.ts'
import { BASELINE_PERIOD, FIRST_ATTEMPT_TARGET, formatRate, GOAL_PERIOD } from '../src/utils/goals.ts'

const API = `http://127.0.0.1:${process.env.BRANCH_SERVER_PORT ?? 8787}/api`
const POLL_MS = 10_000
const EXIT = { ok: 0, error: 1, rejected: 2, inconclusive: 3 } as const

const HELP = `Branch Manager CLI: todo lo que hace la card, desde la terminal.

Uso: bm <comando> [opciones] [--json]

  health                                   Comprueba que la API local responde
  repos                                    Lista los repositorios registrados
  repo add --name N --path P [--base staging] [--dev develop] [--prod main]
  cards                                    Lista las cards
  card add KEY                             Crea la card leyendo el ticket desde Jira
  card set KEY [--repo NOMBRE|ID|none] [--work R] [--dev R] [--stg R]
               [--test R] [--test-base R]   (por defecto <work>-test contra producción)
               [--release true|false] [--merged r1,r2] [--deployed true|false]
               [--comment ID|none]
  card rm KEY
  releases                                 Releases compartidas por varias cards (misma rama de trabajo con Release)
  release RAMA [--repo NOMBRE|ID]          Ramas unidas a la release (merge o cherry-pick), de dónde se cortó cada una
                                           y commits por ticket
  reviews KEY                              Historial de revisiones de la card
  review KEY [--wait]                      PR simulado: pr-review + Claude sobre <rama de trabajo>-test
                                           contra la rama de producción del repo

  plan KEY [--wait]                        Plan de abordaje: lee el ticket en Jira y aplica los criterios de pr-review
  plans KEY                                Planes generados para la card (el último completo)
  plan-publish KEY                         Publica el último plan como nota interna en Jira (pide permiso al usuario)
  prs KEY [--sync]                         PR de la card y si cada entrega salió al primer intento
  estimate KEY --file F.json               Estimator: registra la estimación del ticket (hours, low, high,
                                           includesBackend, breakdown, blockers, assumptions, commentUrl)
  estimates [KEY] [--sync]                 Estimaciones frente a las horas reales de Tempo (--sync las relee)
  compare KEY [--wait]                     Compara la ejecución (Tempo, por bloque) con la estimación
  blocks KEY                               Bloques de la estimación con número, estado, horas de Tempo y de reloj
  block KEY N|NOMBRE --status pending|in_progress|done
                                           Marca un bloque (in_progress = «ahora»)
  state KEY active|paused|blocked [--note "motivo"] [--reason persona|accesos|ticket|otro] [--to CLAVE]
                                           Pausa, bloquea o reactiva el ticket (el motivo es obligatorio al pausar o bloquear;
                                           --reason ticket con --to CLAVE si cambiaste de ticket)
  history KEY                              Historial de estados: tiempo activo, en pausa y bloqueado, con motivo
  lessons                                  Aprendizajes de las comparaciones (cerradas primero) para estimar mejor
  inbox                                    Tickets por aprobar (lo nuevo de Jira y lo agregado a mano)
  propose KEY [KEY…]                       Agrega tickets a «Por aprobar» (dice a quién están asignados en Jira)
  approve KEY|ID [KEY|ID…]                 Pasa a ejecución, en ese orden, tickets que están por aprobar
  metrics [--sync] [--detail] [--from AAAA-MM-DD --to AAAA-MM-DD]
                                           PR aprobados sin retrabajo (por defecto línea base y meta)

Códigos de salida de «review --wait»: 0 aprobado, 2 rechazado, 3 no concluyente, 1 error.
La API debe estar arriba: npm run dev (o npm run server) en branch-client.`

const { values: options, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    json: { type: 'boolean' },
    wait: { type: 'boolean' },
    sync: { type: 'boolean' },
    detail: { type: 'boolean' },
    from: { type: 'string' },
    to: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
    role: { type: 'string' },
    name: { type: 'string' },
    path: { type: 'string' },
    base: { type: 'string' },
    dev: { type: 'string' },
    prod: { type: 'string' },
    repo: { type: 'string' },
    work: { type: 'string' },
    stg: { type: 'string' },
    test: { type: 'string' },
    'test-base': { type: 'string' },
    release: { type: 'string' },
    merged: { type: 'string' },
    deployed: { type: 'string' },
    comment: { type: 'string' },
    file: { type: 'string' },
    status: { type: 'string' },
    note: { type: 'string' },
    reason: { type: 'string' },
    source: { type: 'string' },
  },
})

class CliError extends Error {}

const request = async <T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> => {
  let response: Response
  try {
    response = await fetch(`${API}${path}`, {
      method: init?.method,
      headers: init?.body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    })
  } catch {
    throw new CliError(`La API de Branch Manager no responde en ${API}. Arráncala con «npm run dev» en branch-client.`)
  }
  const data = (await response.json()) as T & { error?: string }
  if (!response.ok) throw new CliError(data.error ?? `La API respondió ${response.status}`)
  return data
}

const print = (human: string, data: unknown) => {
  console.log(options.json ? JSON.stringify(data, null, 2) : human)
}

const requireKey = (value: string | undefined) => {
  if (!value) throw new CliError('Falta la clave del ticket (por ejemplo PSE-3117).')
  return value.toUpperCase()
}

const hoursOf = (seconds: number) => Math.round((seconds / 3600) * 100) / 100

const clockOf = (estimate: TicketEstimate) => {
  const values = Object.values(estimate.blockClock)
  return values.length ? hoursOf(values.reduce((sum, value) => sum + value, 0)) : '—'
}

const parseBoolean = (value: string, field: string) => {
  if (value === 'true') return true
  if (value === 'false') return false
  throw new CliError(`--${field} debe ser true o false.`)
}

const findRepository = async (value: string) => {
  const { repositories } = await request<{ repositories: Repository[] }>('/repositories')
  const repository = repositories.find((item) => String(item.id) === value || item.name === value)
  if (!repository) throw new CliError(`No existe el repositorio «${value}». Regístralo con «bm repo add».`)
  return repository
}

const describeReview = (review: Review) =>
  [
    `#${review.id} · ${review.iteration ? `iteración ${review.iteration}` : 'intento'} · ${review.role.toUpperCase()} · ${review.branch} → ${review.base}`,
    `  estado: ${review.status}${review.verdict ? ` · ${review.verdict}` : ''}${review.certified === undefined ? '' : review.certified ? ' · certificada' : ' · sin certificar'}`,
    review.summary && `  resumen: ${review.summary}`,
    ...(review.result?.findings ?? []).map((finding) => `  - [${finding.severity}] ${finding.title}`),
    review.error && `  error: ${review.error}`,
    review.outputDir && `  archivos: ${review.outputDir}`,
  ]
    .filter(Boolean)
    .join('\n')

const reviewExitCode = (review: Review) => {
  if (review.status === 'failed') return EXIT.error
  if (review.decision?.startsWith('APROBADO')) return EXIT.ok
  if (review.decision?.startsWith('RECHAZADO')) return EXIT.rejected
  return EXIT.inconclusive
}

const waitForReview = async (key: string, id: number) => {
  for (;;) {
    const { reviews } = await request<{ reviews: Review[] }>(`/reviews?${new URLSearchParams({ ticket: key })}`)
    const review = reviews.find((item) => item.id === id)
    if (!review) throw new CliError(`La revisión #${id} desapareció.`)
    if (review.status === 'done' || review.status === 'failed') return review
    if (!options.json) console.error(`… ${review.status} (${new Date().toLocaleTimeString()})`)
    await sleep(POLL_MS)
  }
}

const describeDelivery = (delivery: Delivery) => {
  const status =
    delivery.firstAttempt === true
      ? 'aprobado sin devolución'
      : delivery.firstAttempt === null
        ? 'abierto, sin devoluciones'
        : `devuelto (${delivery.reworks})`
  const pullRequests = delivery.pullRequests.map((item) => `#${item.externalId} ${item.state}`).join(', ')
  return `${delivery.ticketKey} → ${delivery.destinationBranch}: ${status} (${pullRequests})`
}

const describePlan = (plan: Plan) => {
  if (plan.status !== 'done' || !plan.content) {
    return `#${plan.id} · ${plan.status}${plan.error ? ` · ${plan.error}` : ''}`
  }
  const content = plan.content
  const section = (title: string, items: string[]) => (items.length ? [`${title}:`, ...items.map((item) => `  - ${item}`)] : [])
  return [
    `#${plan.id} · ${content.ticket_type} · ${content.summary}`,
    ...section(
      'Criterios',
      content.acceptance_criteria.map((item) => `${item.criterion} (${item.source})`),
    ),
    ...section(
      'Preguntas',
      content.questions.map((item) => `${item.question} → ${item.to}`),
    ),
    ...section('Alcance', content.scope_in),
    ...section('Fuera de alcance', content.scope_out),
    ...section('Áreas', content.affected_areas.map((item) => `${item.location}: ${item.reason}`)),
    ...section('Pasos', content.approach),
    ...section('Riesgos', content.risks.map((item) => `${item.risk} → ${item.mitigation}`)),
    `Despliegue: ${content.deploy_expectation}`,
    ...section('QA', content.qa_checks),
    ...section('pr-review', content.pr_review_watchpoints),
    ...(plan.jiraCommentUrl ? [`Jira: ${plan.jiraCommentUrl}`] : []),
  ].join('\n')
}

const latestPlan = async (key: string) => {
  const { plans } = await request<{ plans: Plan[] }>(`/plans?${new URLSearchParams({ ticket: key })}`)
  return plans[plans.length - 1]
}

const describeRelease = (graph: ReleaseGraph) => {
  const branches = graph.branches.filter((branch) => branch.method !== 'sync')
  const syncs = graph.branches.length - branches.length
  const mixed = mixedBranches(graph)
  return [
    `${graph.branch} (${graph.ref}) · ${graph.commits} commits sobre ${graph.production}`,
    `  base: ${graph.base.sha} ${graph.base.subject}${syncs ? ` · sincronizada con ${graph.production} ${syncs} ${syncs === 1 ? 'vez' : 'veces'}` : ''}`,
    mixed.length
      ? `  ✗ mezcla de bases (release familia ${releaseFamily(graph)}): ${mixed.map((branch) => `${branch.name} [${branch.origin}]`).join(', ')}`
      : `  bases: todas de la familia ${releaseFamily(graph)}`,
    'Ramas:',
    ...branches.map(
      (branch) =>
        `  ${branch.origin === 'main' ? '★' : branch.origin === 'release' ? '·' : '✗'} ${branch.origin.padEnd(7)} ${branch.method.padEnd(11)} ${branch.joined}/${branch.commits}\t${branch.name}${branch.ticketKey ? ` [${branch.ticketKey}]` : ''}${branch.pullRequest ? ` PR #${branch.pullRequest}` : ''}`,
    ),
    `Tickets: ${graph.tickets.map((ticket) => `${ticket.key}(${ticket.commits})`).join(' ')}`,
  ].join('\n')
}

interface InboxTask {
  id: number
  status: string
  ticketKey?: string
  title: string
  phase?: string
  portal?: string
  createdAt: string
}

const inboxOf = (overview: { tasks: InboxTask[] }) =>
  overview.tasks.filter((task) => task.status === 'proposed').sort((a, b) => a.createdAt.localeCompare(b.createdAt))

const printInbox = (overview: { tasks: InboxTask[] }) => {
  const inbox = inboxOf(overview)
  print(
    inbox.map((task) => `${task.id}\t${task.ticketKey ?? '—'}\t${task.portal ?? 'sin portal'}\t${task.phase ?? ''}\t${task.title}`).join('\n') ||
      'No hay nada por aprobar.',
    inbox,
  )
}

const commands: Record<string, (args: string[]) => Promise<number | void>> = {
  async inbox() {
    printInbox(await request<{ tasks: InboxTask[] }>('/agents'))
  },

  async propose(keys) {
    if (!keys.length) throw new CliError('Uso: bm propose KEY [KEY…]')
    printInbox(await request<{ tasks: InboxTask[] }>('/agents/ingest/ticket', { method: 'POST', body: { ticket: keys.join(' ') } }))
  },

  async approve(refs) {
    if (!refs.length) throw new CliError('Uso: bm approve KEY|ID [KEY|ID…]')
    const inbox = inboxOf(await request<{ tasks: InboxTask[] }>('/agents'))
    const ids = refs.map((ref) => {
      const task = /^\d+$/.test(ref) ? inbox.find((item) => item.id === Number(ref)) : inbox.find((item) => item.ticketKey === ref.toUpperCase())
      if (!task) throw new CliError(`${ref} no está por aprobar (míralo con «bm inbox»).`)
      return task.id
    })
    const overview = await request<{ tasks: InboxTask[] }>('/agents/tasks/approve', { method: 'POST', body: { ids } })
    const passed = overview.tasks.filter((task) => ids.includes(task.id) && task.status !== 'proposed')
    print(passed.map((task) => `${task.ticketKey ?? task.id}\t${task.status}`).join('\n') || 'No pasé nada.', passed)
  },

  async health() {
    const { repositories } = await request<{ repositories: Repository[] }>('/repositories')
    print(`API activa en ${API} · ${repositories.length} repositorio(s).`, { ok: true, api: API })
  },

  async repos() {
    const { repositories } = await request<{ repositories: Repository[] }>('/repositories')
    print(
      repositories
        .map(
          (item) =>
            `${item.id}\t${item.name}\t${item.path}\tbase=${item.baseBranch} dev=${item.developmentBranch} prod=${item.productionBranch}`,
        )
        .join('\n') || 'No hay repositorios registrados.',
      repositories,
    )
  },

  async repo([action]) {
    if (action !== 'add') throw new CliError('Uso: bm repo add --name N --path P [--base] [--dev] [--prod]')
    const { repository } = await request<{ repository: Repository }>('/repositories', {
      method: 'POST',
      body: {
        name: options.name,
        path: options.path,
        baseBranch: options.base ?? 'staging',
        developmentBranch: options.dev ?? 'develop',
        productionBranch: options.prod ?? 'main',
      },
    })
    print(`Repositorio #${repository.id} ${repository.name} registrado.`, repository)
  },

  async cards() {
    const { cards } = await request<{ cards: TrackedTicket[] }>('/cards')
    print(
      cards.map((card) => `${card.key}\t${card.deployedAt ? 'producción' : 'pendiente'}\t${card.summary}`).join('\n') ||
        'No hay cards.',
      cards,
    )
  },

  async card([action, rawKey]) {
    const key = requireKey(rawKey)

    if (action === 'add') {
      const { issues } = await request<{ issues: JiraTicket[] }>(`/jira/search?${new URLSearchParams({ q: key })}`)
      const ticket = issues.find((issue) => issue.key === key)
      if (!ticket) throw new CliError(`Jira no devolvió el ticket ${key}.`)
      const { card } = await request<{ card: TrackedTicket }>('/cards', { method: 'POST', body: ticket })
      return print(`Card ${card.key} creada: ${card.summary}`, card)
    }

    if (action === 'rm') {
      await request(`/cards/${encodeURIComponent(key)}`, { method: 'DELETE' })
      return print(`Card ${key} borrada.`, { ok: true })
    }

    if (action === 'set') {
      const branches: Partial<TicketBranches> = {}
      if (options.work !== undefined) branches.work = options.work
      if (options.dev !== undefined) branches.dev = options.dev
      if (options.stg !== undefined) branches.stg = options.stg
      if (options.test !== undefined) branches.test = options.test
      if (options['test-base'] !== undefined) branches.testBase = options['test-base']
      if (options.release !== undefined) branches.hasRelease = parseBoolean(options.release, 'release')
      if (options.merged !== undefined) branches.merged = options.merged.split(',').map((item) => item.trim()).filter(Boolean)

      const changes: Record<string, unknown> = {}
      if (Object.keys(branches).length) changes.branches = branches
      if (options.repo !== undefined) {
        changes.repositoryId = options.repo === 'none' ? null : (await findRepository(options.repo)).id
      }
      if (options.deployed !== undefined) {
        changes.deployedAt = parseBoolean(options.deployed, 'deployed') ? new Date().toISOString() : null
      }
      if (options.comment !== undefined) changes.featuredCommentId = options.comment === 'none' ? null : options.comment
      if (!Object.keys(changes).length) throw new CliError('No indicaste ningún cambio para la card.')

      const { card } = await request<{ card: TrackedTicket }>(`/cards/${encodeURIComponent(key)}`, {
        method: 'PATCH',
        body: changes,
      })
      return print(`Card ${card.key} actualizada.`, card)
    }

    throw new CliError('Uso: bm card add|set|rm KEY')
  },

  async plan([rawKey]) {
    const key = requireKey(rawKey)
    const { plan } = await request<{ plan: Plan }>('/plans', { method: 'POST', body: { ticketKey: key } })
    if (!options.wait) return print(`Plan #${plan.id} en cola para ${key}.`, plan)
    for (;;) {
      const current = await latestPlan(key)
      if (current && current.id === plan.id && (current.status === 'done' || current.status === 'failed')) {
        print(describePlan(current), current)
        return current.status === 'done' ? EXIT.ok : EXIT.error
      }
      if (!options.json) console.error(`… ${current?.status ?? 'queued'} (${new Date().toLocaleTimeString()})`)
      await sleep(POLL_MS)
    }
  },

  async plans([rawKey]) {
    const key = requireKey(rawKey)
    const plan = await latestPlan(key)
    print(plan ? describePlan(plan) : `No hay planes para ${key}.`, plan ?? null)
  },

  async 'plan-publish'([rawKey]) {
    const key = requireKey(rawKey)
    const plan = await latestPlan(key)
    if (!plan || plan.status !== 'done') throw new CliError(`No hay un plan listo para ${key}.`)
    const { plan: published } = await request<{ plan: Plan }>(`/plans/${plan.id}/publish`, { method: 'POST', body: {} })
    print(`Plan publicado en Jira: ${published.jiraCommentUrl}`, published)
  },

  async prs([rawKey]) {
    const key = requireKey(rawKey)
    const data = options.sync
      ? await request<{ deliveries: Delivery[] }>('/pull-requests/sync', { method: 'POST', body: { ticketKey: key } })
      : await request<{ deliveries: Delivery[] }>(`/pull-requests?${new URLSearchParams({ ticket: key })}`)
    print(data.deliveries.map(describeDelivery).join('\n') || `No hay PR registrados para ${key}.`, data.deliveries)
  },

  async metrics() {
    const periods =
      options.from && options.to
        ? [{ label: `${options.from} → ${options.to}`, from: options.from, to: options.to }]
        : [BASELINE_PERIOD, GOAL_PERIOD]
    if (options.sync) {
      for (const period of periods) {
        await request('/pull-requests/sync', { method: 'POST', body: { from: period.from, to: period.to } })
      }
    }
    interface DeliveryDetail {
      repository: string
      ticketKey: string
      destinationBranch: string
      firstAttempt: boolean | null
      reworks: number
      reviewerComments: number
      reviewers: string[]
      pullRequests: string[]
    }
    const results = await Promise.all(
      periods.map(async (period) => {
        const params = new URLSearchParams({ from: period.from, to: period.to, ...(options.detail && { detail: '1' }) })
        const data = await request<{ metrics: DeliveryMetrics; deliveries?: DeliveryDetail[] }>(`/metrics?${params}`)
        return { period, metrics: data.metrics, deliveries: data.deliveries ?? [] }
      }),
    )
    const line = (item: DeliveryDetail) =>
      `    ${item.firstAttempt === true ? '✓' : item.firstAttempt === null ? '·' : '✗'} ${item.repository} ${item.ticketKey} → ${item.destinationBranch}` +
      ` · devoluciones ${item.reworks} · aclaraciones ${item.reviewerComments} · ${item.reviewers.join(', ') || 'sin revisor'} · ${item.pullRequests.join(' ')}`
    print(
      [
        `PR aprobados sin devolución del revisor (meta ${formatRate(FIRST_ATTEMPT_TARGET)}):`,
        ...results.flatMap(({ period, metrics, deliveries }) => [
          `  ${period.label}: ${formatRate(metrics.rate)} (${metrics.firstAttempt} de ${metrics.closed} PR)` +
            ` · aclaraciones del revisor: ${metrics.reviewerComments}`,
          ...deliveries.map(line),
        ]),
      ].join('\n'),
      results,
    )
  },

  async releases() {
    const { releases } = await request<{ releases: Array<ReleaseGroup & { repositoryName?: string }> }>('/releases')
    print(
      releases
        .map((item) => `${item.repositoryName ?? item.repositoryId}\t${item.branch}\t${item.ticketKeys.join(',')}`)
        .join('\n') || 'No hay releases compartidas por varias cards.',
      releases,
    )
  },

  async release([branch]) {
    if (!branch) throw new CliError('Uso: bm release RAMA [--repo NOMBRE|ID]')
    const { releases } = await request<{ releases: ReleaseGroup[] }>('/releases')
    const repositoryId = options.repo
      ? (await findRepository(options.repo)).id
      : releases.find((item) => item.branch === branch)?.repositoryId
    if (!repositoryId) throw new CliError(`Ninguna release agrupa la rama «${branch}». Indica el repositorio con --repo.`)
    const params = new URLSearchParams({ repositoryId: String(repositoryId), branch })
    const { graph } = await request<{ graph: ReleaseGraph }>(`/releases/graph?${params}`)
    print(describeRelease(graph), graph)
  },

  async estimate([rawKey]) {
    const key = requireKey(rawKey)
    if (!options.file) throw new CliError('Uso: bm estimate KEY --file estimacion.json')
    let body: Record<string, unknown>
    try {
      body = JSON.parse(readFileSync(options.file, 'utf8')) as Record<string, unknown>
    } catch {
      throw new CliError(`No pude leer el JSON de ${options.file}.`)
    }
    const estimate = await request<TicketEstimate>('/agents/estimates', {
      method: 'POST',
      body: { ...body, ticketKey: key, source: options.source ?? body.source ?? 'cli' },
    })
    print(`${estimate.ticketKey}: ${estimate.hours} h (${estimate.low}–${estimate.high} h) registrada en Estimator.`, estimate)
  },

  async estimates([rawKey]) {
    const key = rawKey?.toUpperCase()
    let estimates: TicketEstimate[]
    if (options.sync) {
      const overview = await request<AgentsOverview>(`/agents/estimates${key ? `/${key}` : ''}/sync`, { method: 'POST', body: {} })
      if (overview.estimator.lastError) console.error(`Tempo: ${overview.estimator.lastError}`)
      estimates = overview.estimates
    } else estimates = await request<TicketEstimate[]>('/agents/estimates')
    const rows = estimates.filter((item) => !key || item.ticketKey === key)
    print(
      rows
        .map(
          (item) =>
            `${item.ticketKey}\testimado ${item.hours} h (${item.low}–${item.high})\treal ${item.actualHours ?? '—'} h\treloj ${clockOf(item)} h\tbloqueado ${hoursOf(item.timeline.blockedSeconds)} h\t${item.deviationPct === undefined ? '' : `${item.deviationPct > 0 ? '+' : ''}${item.deviationPct} %`}\t${item.done ? 'cerrado' : (item.status ?? '')}${item.blockers.length ? `\t${item.blockers.length} bloqueante(s)` : ''}`,
        )
        .join('\n') || (key ? `${key} no tiene estimación.` : 'No hay estimaciones.'),
      rows,
    )
    return key && !rows.length ? EXIT.error : EXIT.ok
  },

  async blocks([rawKey]) {
    const key = requireKey(rawKey)
    const estimate = (await request<TicketEstimate[]>('/agents/estimates')).find((item) => item.ticketKey === key)
    if (!estimate) throw new CliError(`${key} no tiene estimación.`)
    const actual = new Map((estimate.comparison?.blocks ?? []).map((block) => [block.block, block.actual]))
    print(
      [
        `${key} · ${estimate.state}${estimate.stateNote ? ` (${estimate.stateNote}${estimate.stateReason ? ` · ${estimate.stateReason}` : ''})` : ''} · en pausa ${hoursOf(estimate.timeline.pausedSeconds)} h · bloqueado ${hoursOf(estimate.timeline.blockedSeconds)} h`,
        ...estimate.breakdown.map(
          (block, index) =>
            `${String(index + 1).padStart(2)}. [${(estimate.blockStatus[block.block]?.status ?? 'pending').padEnd(11)}] ${block.block} · ${actual.get(block.block) ?? 0}/${block.hours} h${estimate.blockClock[block.block] === undefined ? '' : ` · reloj ${hoursOf(estimate.blockClock[block.block])} h`}`,
        ),
      ].join('\n'),
      estimate,
    )
  },

  async block([rawKey, ref]) {
    const key = requireKey(rawKey)
    if (!ref || !options.status) throw new CliError('Uso: bm block KEY N|NOMBRE --status pending|in_progress|done')
    await request<AgentsOverview>(`/agents/estimates/${key}/blocks`, { method: 'PATCH', body: { block: ref, status: options.status } })
    print(`${key}: bloque «${ref}» → ${options.status}.`, { ticketKey: key, block: ref, status: options.status })
  },

  async state([rawKey, state]) {
    const key = requireKey(rawKey)
    if (!state) throw new CliError('Uso: bm state KEY active|paused|blocked [--note "motivo"]')
    await request<AgentsOverview>(`/agents/estimates/${key}/state`, { method: 'PATCH', body: { state, note: options.note, reason: options.reason, otherTicket: options.to } })
    const why = [options.note, options.reason, options.to].filter(Boolean).join(' · ')
    print(`${key}: ${state}${why ? ` (${why})` : ''}.`, { ticketKey: key, state, note: options.note, reason: options.reason, otherTicket: options.to })
  },

  async history([rawKey]) {
    const key = requireKey(rawKey)
    const estimate = (await request<TicketEstimate[]>('/agents/estimates')).find((item) => item.ticketKey === key)
    if (!estimate) throw new CliError(`${key} no tiene estimación.`)
    const { timeline } = estimate
    const when = (iso: string) => new Date(iso).toLocaleString('es-CO', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
    print(
      [
        `${key} · activo ${hoursOf(timeline.activeSeconds)} h · en pausa ${hoursOf(timeline.pausedSeconds)} h · bloqueado ${hoursOf(timeline.blockedSeconds)} h`,
        ...timeline.byReason.map((item) => `  ${item.state === 'paused' ? 'pausa' : 'bloqueo'} por ${item.reason}: ${hoursOf(item.seconds)} h (${item.count} vez/veces)`),
        '',
        ...timeline.history.map(
          (item) =>
            `${when(item.startedAt)} → ${item.endedAt ? when(item.endedAt) : 'ahora'} · ${item.state.padEnd(7)} · ${hoursOf(item.seconds)} h${item.reason ? ` · ${item.reason}` : ''}${item.otherTicket ? ` → ${item.otherTicket}` : ''}${item.note ? ` · ${item.note}` : ''}`,
        ),
      ].join('\n'),
      timeline,
    )
  },

  async lessons() {
    const compared = (await request<TicketEstimate[]>('/agents/estimates'))
      .filter((item) => item.comparison && (item.comparison.lessons.length || item.comparison.causes.length))
      .sort((a, b) => Number(a.comparison?.partial) - Number(b.comparison?.partial) || (b.comparedAt ?? '').localeCompare(a.comparedAt ?? ''))
    print(
      compared
        .map((item) => {
          const comparison = item.comparison as EstimateComparison
          const deviation = comparison.totalEstimated ? Math.round(((comparison.totalActual - comparison.totalEstimated) / comparison.totalEstimated) * 100) : 0
          return [
            `${item.ticketKey} · ${item.summary} · ${item.includesBackend ? 'con backend' : 'sin backend'} · estimado ${comparison.totalEstimated} h, ejecutado ${comparison.totalActual} h (${deviation > 0 ? '+' : ''}${deviation} %)${comparison.partial ? ' · parcial' : ''}`,
            ...comparison.blocks.filter((block) => block.actual > block.estimated * 1.25 || block.actual < block.estimated * 0.75).map((block) => `  bloque desviado: ${block.block} ${block.estimated} → ${block.actual} h`),
            ...(item.timeline.byReason.length ? [`  esperas: ${item.timeline.byReason.map((wait) => `${wait.state === 'paused' ? 'pausa' : 'bloqueo'} por ${wait.reason} ${hoursOf(wait.seconds)} h`).join(', ')}`] : []),
            ...(comparison.totalClock !== undefined ? [`  reloj: ${comparison.totalClock} h de trabajo frente a ${comparison.totalActual} h en Tempo`] : []),
            ...comparison.causes.map((cause) => `  causa: ${cause}`),
            ...comparison.lessons.map((lesson) => `  aprendizaje: ${lesson}`),
          ].join('\n')
        })
        .join('\n\n') || 'Aún no hay comparaciones con aprendizajes.',
      compared.map((item) => ({ ticketKey: item.ticketKey, includesBackend: item.includesBackend, comparison: item.comparison })),
    )
  },

  async compare([rawKey]) {
    const key = requireKey(rawKey)
    await request<AgentsOverview>(`/agents/estimates/${key}/compare`, { method: 'POST', body: {} })
    if (!options.wait) return print(`Comparación de ${key} en curso; mírala en /agentes o con «bm compare ${key} --wait».`, { ticketKey: key })
    for (;;) {
      await sleep(POLL_MS)
      const estimate = (await request<TicketEstimate[]>('/agents/estimates')).find((item) => item.ticketKey === key)
      if (!estimate || estimate.comparing) continue
      if (estimate.compareError) throw new CliError(estimate.compareError)
      const comparison = estimate.comparison
      if (!comparison) throw new CliError('La comparación no dejó resultado.')
      print(
        [
          `${key}: estimado ${comparison.totalEstimated} h · ejecutado ${comparison.totalActual} h${comparison.partial ? ' (parcial)' : ''}`,
          comparison.summary,
          ...comparison.blocks.map((block) => `  ${block.block}: ${block.estimated} → ${block.actual} h${block.note ? ` · ${block.note}` : ''}`),
          ...comparison.lessons.map((item) => `  aprendizaje: ${item}`),
        ].join('\n'),
        comparison,
      )
      return
    }
  },

  async reviews([rawKey]) {
    const key = requireKey(rawKey)
    const { reviews } = await request<{ reviews: Review[] }>(`/reviews?${new URLSearchParams({ ticket: key })}`)
    print(reviews.map(describeReview).join('\n\n') || `No hay revisiones para ${key}.`, reviews)
  },

  async review([rawKey]) {
    const key = requireKey(rawKey)
    if (options.role !== undefined && options.role !== 'test') {
      throw new CliError('pr-review solo se corre sobre la rama -test, no sobre -dev ni -stg.')
    }

    const { review } = await request<{ review: Review }>('/reviews', { method: 'POST', body: { ticketKey: key } })
    if (!options.wait) return print(`Revisión #${review.id} en cola para ${review.branch} → ${review.base}.`, review)

    const finished = await waitForReview(key, review.id)
    print(describeReview(finished), finished)
    return reviewExitCode(finished)
  },
}

const [command, ...args] = positionals
if (options.help || !command || !commands[command]) {
  console.log(HELP)
  process.exit(command && !options.help ? EXIT.error : EXIT.ok)
}

try {
  process.exitCode = (await commands[command](args)) ?? EXIT.ok
} catch (error) {
  console.error(error instanceof CliError ? error.message : error)
  process.exitCode = EXIT.error
}
