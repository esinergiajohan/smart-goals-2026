import { useRef, useState } from 'react'
import type { AuditState, WatchedTicket, WatchState } from '../../../types/agents.ts'
import type { PendingComment } from '../../../types/jira.ts'
import { truncate } from '../../../utils/truncate.ts'
import { Button } from '../../01-atoms/button/Button.tsx'
import { Icon } from '../../01-atoms/icon/Icon.tsx'
import { ConfirmDialog } from '../../02-molecules/confirm-dialog/ConfirmDialog.tsx'
import jiraBug from './jira-bug.svg'
import jiraTask from './jira-task.svg'
import './ticket-watch.scss'

const JIRA_BROWSE = 'https://esinergia.atlassian.net/browse/'

const STATE_LABEL: Record<WatchState, string> = {
  working: 'En curso',
  awaiting_approval: 'Esperando aprobación',
  approved: 'Aprobado',
  blocked_deploy: 'Bloqueado para despliegue',
  blocked_customer: 'Esperando al cliente',
  unclear: 'Por aclarar',
}

type Portal = { id: number; name: string }
type WatchUpdate = (ticketKey: string, patch: { dismiss?: boolean; restore?: boolean; rank?: number | null }) => void
type HandOffRequest = { ticketKey?: string; repositoryId?: number }

function RankInput({ ticket, onUpdate }: { ticket: WatchedTicket; onUpdate: WatchUpdate }) {
  const [value, setValue] = useState(ticket.rank ? String(ticket.rank) : '')
  const commit = () => {
    const parsed = Number(value)
    if (!value.trim()) {
      if (ticket.rank) onUpdate(ticket.ticketKey, { rank: null })
    } else if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 999 && parsed !== ticket.rank) {
      onUpdate(ticket.ticketKey, { rank: parsed })
    }
  }
  return (
    <label className="ticket-watch__rank">
      <span>Orden</span>
      <input
        type="number"
        min={1}
        max={999}
        inputMode="numeric"
        value={value}
        aria-label={`Orden de abordaje de ${ticket.ticketKey}`}
        placeholder="—"
        onChange={(event) => setValue(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur()
        }}
      />
    </label>
  )
}

const TASK_LABEL = { proposed: 'Por aprobar', queued: 'En cola', running: 'Trabajando', waiting_user: 'Te necesita', waiting_cloud: 'En la nube' } as const

const AUDIT_DRAWERS: Array<{ state: AuditState; title: string; short: string }> = [
  { state: 'awaiting_prod', title: 'Esperando paso a prod', short: 'Por prod' },
  { state: 'done_prod', title: 'Completado en prod', short: 'En prod' },
  { state: 'not_applicable', title: 'Ya no aplica', short: 'No aplica' },
  { state: 'blocked', title: 'Bloqueado', short: 'Bloqueado' },
]

const OPEN_STATUS = /^(abierto|en curso|reabierto)$/i
const DRAWER_KEY = 'agents.drawer'

// IDs de issuetype en el Jira de Esinergia.
const PSE_TYPES = [
  { id: '10101', name: 'Tarea', icon: jiraTask },
  { id: '10105', name: 'Error', icon: jiraBug },
] as const
type PseType = (typeof PSE_TYPES)[number]

const slaLeft = (ticket: WatchedTicket) => {
  if (ticket.projectKey !== 'PSE') return null
  if (ticket.slaBreached) return Math.min(ticket.slaRemainingMs ?? 0, 0) - 1
  return ticket.slaRemainingMs ?? null
}

const byUrgency = (a: WatchedTicket, b: WatchedTicket) => {
  const left = [slaLeft(a), slaLeft(b)]
  if (left[0] !== null && left[1] !== null) return left[0] - left[1]
  if (left[0] !== null) return -1
  if (left[1] !== null) return 1
  return Date.parse(b.jiraUpdated) - Date.parse(a.jiraUpdated)
}

const formatAuditDate = (iso: string) => iso.split('-').reverse().join('-')

interface MiniTicketProps {
  ticket: WatchedTicket
  portals: Portal[]
  onUpdate: WatchUpdate
  onHandOff: (request: HandOffRequest) => void
  detail?: string
  alert?: PendingComment
}

export function MiniTicket({ ticket, portals, onUpdate, onHandOff, detail, alert }: MiniTicketProps) {
  const [portal, setPortal] = useState('')
  const chosen = portal || (ticket.suggestedRepositoryId ? String(ticket.suggestedRepositoryId) : '')
  const blocked = ticket.state === 'blocked_deploy' || ticket.state === 'blocked_customer'

  return (
    <li className={`ticket-watch__mini${ticket.slaBreached ? ' ticket-watch__mini--breached' : ''}${ticket.needsYou ? ' ticket-watch__mini--needs-you' : ''}${alert ? ' ticket-watch__mini--alert' : ''}`}>
      <div className="ticket-watch__head">
        {ticket.rank && <span className="ticket-watch__order" aria-label={`Número ${ticket.rank} en el orden de abordaje`}>{ticket.rank}</span>}
        <span className="ticket-watch__project">{ticket.projectKey}</span>
        <a href={`${JIRA_BROWSE}${ticket.ticketKey}`} target="_blank" rel="noreferrer">{ticket.ticketKey}</a>
      </div>
      <p className="ticket-watch__summary" title={ticket.summary}>{ticket.summary}</p>
      {alert && (
        <a className="ticket-watch__alert" href={alert.url} target="_blank" rel="noopener noreferrer">
          <span className="ticket-watch__alert-author">
            <Icon name="alert" />
            <span className="visually-hidden">Comentario sin responder de </span>
            {alert.author}
          </span>
          <span className="ticket-watch__alert-excerpt">{truncate(alert.excerpt, 80)}</span>
          <span className="visually-hidden"> (se abre en una pestaña nueva)</span>
        </a>
      )}
      {(ticket.slaText || detail) && (
        <p className={`ticket-watch__sla${ticket.slaBreached ? ' ticket-watch__sla--breached' : ''}`}>{[ticket.slaText, detail].filter(Boolean).join(' · ')}</p>
      )}
      <p className="ticket-watch__reason" title={ticket.reason}>{STATE_LABEL[ticket.state]}: {ticket.reason}</p>
      {ticket.blockers.length > 0 && (
        <details className="ticket-watch__blockers">
          <summary>{blocked ? 'Depende de' : 'Falta confirmar'} ({ticket.blockers.length})</summary>
          {ticket.blockers.map((blocker) => <code key={blocker}>{blocker}</code>)}
        </details>
      )}
      {ticket.dismissed ? (
        <div className="ticket-watch__tools">
          <span className="ticket-watch__chip">{ticket.status}</span>
          <Button variant="ghost" aria-label={`Restaurar ${ticket.ticketKey}`} onClick={() => onUpdate(ticket.ticketKey, { restore: true })}>Restaurar</Button>
        </div>
      ) : (
        <>
          {ticket.openTask ? (
            <span className="ticket-watch__task">{TASK_LABEL[ticket.openTask.status as keyof typeof TASK_LABEL] ?? ticket.openTask.status}{ticket.openTask.agent && ` · ${ticket.openTask.agent}`}</span>
          ) : (
            <div className="ticket-watch__handoff">
              <select aria-label={`Portal de ${ticket.ticketKey}`} value={chosen} onChange={(event) => setPortal(event.target.value)}>
                <option value="">Portal…</option>
                {portals.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
              <Button variant="success" disabled={!chosen} onClick={() => onHandOff({ ticketKey: ticket.ticketKey, repositoryId: Number(chosen) })}>Entregar</Button>
            </div>
          )}
          <div className="ticket-watch__tools">
            <span className="ticket-watch__chip">{ticket.status}</span>
            <RankInput key={`${ticket.ticketKey}-${ticket.rank ?? 'x'}`} ticket={ticket} onUpdate={onUpdate} />
            <Button variant="ghost" aria-label={`Descartar ${ticket.ticketKey}`} onClick={() => onUpdate(ticket.ticketKey, { dismiss: true })}>Descartar</Button>
          </div>
        </>
      )}
    </li>
  )
}

export function HandOffDialog({ request, count, onCancel, onConfirm }: { request?: HandOffRequest; count: number; onCancel: () => void; onConfirm: (request: HandOffRequest) => void }) {
  return (
    <ConfirmDialog
      open={request !== undefined}
      title={request?.ticketKey ? `Entregar ${request.ticketKey} al equipo` : `Entregar ${count} tickets al equipo`}
      confirmLabel="Entregar y empezar"
      onCancel={onCancel}
      onConfirm={() => request && onConfirm(request)}
    >
      Un orquestador libre tomará {request?.ticketKey ? 'este ticket' : 'los tickets, uno por portal a la vez y en el orden que numeraste'}: cortará <code>feature/&lt;CLAVE&gt;</code> desde la rama de producción del portal (el árbol debe estar limpio), moverá el ticket con «Agente inicia a trabajar» si está Abierto y trabajará sin hacer commit ni push. Te avisará en el chat cuando termine o necesite algo.
    </ConfirmDialog>
  )
}

interface WatchActions {
  portals: Portal[]
  alerts: Map<string, PendingComment>
  onUpdate: WatchUpdate
  onHandOff: (ticketKey: string, repositoryId?: number) => Promise<boolean>
  onHandOffRanked: () => Promise<boolean>
}

export function RankedLane({ tickets, portals, alerts, onUpdate, onHandOff, onHandOffRanked }: WatchActions & { tickets: WatchedTicket[] }) {
  const [request, setRequest] = useState<HandOffRequest>()
  const ranked = tickets.filter((ticket) => !ticket.dismissed && ticket.rank).sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0))

  return (
    <div className="work-board__lane work-board__lane--order">
      <div className="work-board__lane-head">
        <h3>Orden de abordaje <span>{ranked.length}</span></h3>
        {ranked.length > 0 && <Button variant="success" onClick={() => setRequest({})}>Entregar en orden</Button>}
      </div>
      {ranked.length > 0 ? (
        <ul className="ticket-watch__mini-list">
          {ranked.map((ticket) => <MiniTicket key={ticket.ticketKey} ticket={ticket} portals={portals} onUpdate={onUpdate} onHandOff={setRequest} alert={alerts.get(ticket.ticketKey)} />)}
        </ul>
      ) : (
        <p className="work-board__empty">Numera tickets en las pestañas de la izquierda; el número más bajo va primero.</p>
      )}
      <HandOffDialog
        request={request}
        count={ranked.length}
        onCancel={() => setRequest(undefined)}
        onConfirm={(current) => {
          setRequest(undefined)
          if (current.ticketKey) void onHandOff(current.ticketKey, current.repositoryId)
          else void onHandOffRanked()
        }}
      />
    </div>
  )
}

interface Drawer {
  id: string
  title: string
  short: string
  hint: string
  tickets: WatchedTicket[]
  variant?: 'alert'
  detail?: (ticket: WatchedTicket) => string | undefined
}

export function TicketDrawers({ tickets, portals, alerts, onUpdate, onHandOff }: Omit<WatchActions, 'onHandOffRanked'> & { tickets: WatchedTicket[] }) {
  const [openId, setOpenId] = useState<string | null>(() => localStorage.getItem(DRAWER_KEY))
  const [pseFilters, setPseFilters] = useState<Record<string, PseType | undefined>>({})
  const [request, setRequest] = useState<HandOffRequest>()
  const rail = useRef<HTMLDivElement>(null)
  const setFilter = (id: string, type?: PseType) => {
    setPseFilters((filters) => ({ ...filters, [id]: type }))
  }
  const select = (id: string | null) => {
    setOpenId(id)
    if (id) localStorage.setItem(DRAWER_KEY, id)
    else {
      localStorage.removeItem(DRAWER_KEY)
      if (openId) setFilter(openId)
    }
  }
  const live = tickets.filter((ticket) => !ticket.dismissed)
  const allDrawers: Drawer[] = [
    {
      id: 'open',
      title: 'Abiertos y en curso',
      short: 'Abiertos',
      hint: 'Primero los PSE con el SLA más cercano a vencer; luego los demás.',
      tickets: live.filter((ticket) => OPEN_STATUS.test(ticket.status)).sort(byUrgency),
    },
    {
      id: 'unclassified',
      title: 'Unclassified',
      short: 'Unclassified',
      variant: 'alert',
      hint: 'Sin tu comentario «Auditado dd-mm-aaaa …» en Jira.',
      tickets: live.filter((ticket) => !ticket.auditState),
    },
    ...AUDIT_DRAWERS.map((drawer) => ({
      id: drawer.state,
      title: drawer.title,
      short: drawer.short,
      hint: `Tu último comentario «Auditado … ${drawer.title.toLowerCase()}».`,
      tickets: live.filter((ticket) => ticket.auditState === drawer.state),
      detail: (ticket: WatchedTicket) => ticket.auditDate && `Auditado el ${formatAuditDate(ticket.auditDate)}`,
    })),
    {
      id: 'dismissed',
      title: 'Descartados',
      short: 'Descartados',
      hint: 'Vuelven cuando el ticket cambia en Jira y el Todero lo recorre.',
      tickets: tickets.filter((ticket) => ticket.dismissed),
    },
  ]
  const drawers = allDrawers
    .filter((drawer) => drawer.tickets.length > 0)
    .map((drawer) => {
      const filter = pseFilters[drawer.id]
      if (!filter) return drawer
      const matches = drawer.tickets.filter(
        (ticket) => ticket.projectKey === 'PSE' && (ticket.parentIssueTypeId ?? ticket.issueTypeId) === filter.id,
      )
      return { ...drawer, tickets: matches }
    })
  const active = drawers.find((drawer) => drawer.id === openId)
  const pseType = active && pseFilters[active.id]
  const shown = active && (active.id === 'open' ? active.tickets : [...active.tickets].sort((a, b) => Number(alerts.has(b.ticketKey)) - Number(alerts.has(a.ticketKey))))

  if (!drawers.length) return null

  return (
    <aside className="ticket-watch__drawers" aria-label="Clasificación de tus tickets">
      <div className="ticket-watch__rail" ref={rail}>
        {drawers.map((drawer) => (
          <button
            key={drawer.id}
            type="button"
            id={`ticket-tab-${drawer.id}`}
            aria-expanded={drawer.id === active?.id}
            aria-controls="ticket-drawer-panel"
            title={drawer.title}
            className={`ticket-watch__tab${drawer.variant ? ` ticket-watch__tab--${drawer.variant}` : ''}`}
            onClick={() => select(drawer.id === active?.id ? null : drawer.id)}
          >
            {drawer.tickets.some((ticket) => alerts.has(ticket.ticketKey)) && (
              <>
                <i className="ticket-watch__tab-alert" aria-hidden="true" />
                <b className="visually-hidden">Con comentarios sin responder: </b>
              </>
            )}
            <b className="ticket-watch__tab-full">{drawer.title}</b>
            <b className="ticket-watch__tab-short" aria-hidden="true">{drawer.short}</b>
            <span>{drawer.tickets.length}</span>
          </button>
        ))}
      </div>
      {active && (
        <section
          key={active.id}
          id="ticket-drawer-panel"
          aria-labelledby={`ticket-tab-${active.id}`}
          className={`ticket-watch__dismissed-panel${active.variant ? ` ticket-watch__dismissed-panel--${active.variant}` : ''}`}
          onKeyDown={(event) => {
            if (event.key !== 'Escape' || event.target instanceof HTMLSelectElement || event.target instanceof HTMLInputElement) return
            select(null)
            rail.current?.querySelector<HTMLButtonElement>(`#ticket-tab-${active.id}`)?.focus()
          }}
        >
          <div className="ticket-watch__drawer-head">
            <h3>{active.title}&nbsp;<span aria-live="polite">{active.tickets.length}</span></h3>
            <div className="ticket-watch__filters" role="group" aria-label="Filtrar PSE por tipo de Jira">
              {PSE_TYPES.map((type) => (
                <button
                  key={type.id}
                  type="button"
                  aria-label={`PSE de tipo ${type.name}`}
                  aria-pressed={pseType === type}
                  title={pseType === type ? 'Quitar filtro y ver todos' : `Mostrar PSE de tipo ${type.name} y sus subtareas`}
                  onClick={() => setFilter(active.id, pseType === type ? undefined : type)}
                >
                  <img src={type.icon} alt="" width="16" height="16" />
                </button>
              ))}
            </div>
          </div>
          <p className="ticket-watch__hint">{active.hint}</p>
          {pseType && active.tickets.length === 0 && (
            <p className="ticket-watch__hint">No hay PSE de tipo «{pseType.name}» en esta pestaña. Pulsa de nuevo el icono para ver todos.</p>
          )}
          <ul className="ticket-watch__mini-list">
            {shown?.map((ticket) => (
              <MiniTicket key={ticket.ticketKey} ticket={ticket} portals={portals} onUpdate={onUpdate} onHandOff={setRequest} detail={active.detail?.(ticket)} alert={alerts.get(ticket.ticketKey)} />
            ))}
          </ul>
        </section>
      )}
      <HandOffDialog
        request={request}
        count={0}
        onCancel={() => setRequest(undefined)}
        onConfirm={(current) => {
          setRequest(undefined)
          if (current.ticketKey) void onHandOff(current.ticketKey, current.repositoryId)
        }}
      />
    </aside>
  )
}
