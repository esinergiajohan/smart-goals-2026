import { useState } from 'react'
import type { ToderoStatus, WatchedTicket, WatchState } from '../../../types/agents.ts'
import { Button } from '../../01-atoms/button/Button.tsx'
import { ConfirmDialog } from '../../02-molecules/confirm-dialog/ConfirmDialog.tsx'
import './ticket-watch.scss'

const JIRA_BROWSE = 'https://esinergia.atlassian.net/browse/'

const GROUPS: Array<{ id: string; title: string; hint: string; pick: (ticket: WatchedTicket) => boolean }> = [
  { id: 'attention', title: 'Por aclarar o con SLA en riesgo', hint: 'Necesitan tu ojo antes de decidir.', pick: (t) => t.state === 'unclear' || t.needsYou },
  { id: 'awaiting_approval', title: 'Esperando aprobación', hint: 'Listos en Staging; falta el cliente o el líder.', pick: (t) => !t.needsYou && t.state === 'awaiting_approval' },
  { id: 'approved', title: 'Aprobados', hint: 'Autorizados para pasar a producción.', pick: (t) => !t.needsYou && t.state === 'approved' },
  { id: 'blocked_deploy', title: 'Bloqueados para despliegue', hint: 'Completos en Staging, dependen de ramas o trabajo de otros.', pick: (t) => !t.needsYou && t.state === 'blocked_deploy' },
  { id: 'blocked_customer', title: 'Esperando al cliente', hint: 'Dependen de información del cliente.', pick: (t) => !t.needsYou && t.state === 'blocked_customer' },
  { id: 'working', title: 'En curso', hint: 'Sin señales de cierre.', pick: (t) => !t.needsYou && t.state === 'working' },
]

const STATE_LABEL: Record<WatchState, string> = {
  working: 'En curso',
  awaiting_approval: 'Esperando aprobación',
  approved: 'Aprobado',
  blocked_deploy: 'Bloqueado para despliegue',
  blocked_customer: 'Esperando al cliente',
  unclear: 'Por aclarar',
}

interface TicketWatchProps {
  tickets: WatchedTicket[]
  portals: Array<{ id: number; name: string }>
  onHandOff: (ticketKey: string, repositoryId?: number) => Promise<boolean>
  onHandOffRanked: () => Promise<boolean>
  status: ToderoStatus
  onRun: () => void
  onUpdate: (ticketKey: string, patch: { dismiss?: boolean; restore?: boolean; rank?: number | null }) => void
}

const ago = (iso: string) => {
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000))
  return minutes < 1 ? 'hace un momento' : minutes < 60 ? `hace ${minutes} min` : `hace ${Math.round(minutes / 60)} h`
}

function RankInput({ ticket, onUpdate }: { ticket: WatchedTicket; onUpdate: TicketWatchProps['onUpdate'] }) {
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

export function TicketWatch({ tickets, portals, status, onRun, onUpdate, onHandOff, onHandOffRanked }: TicketWatchProps) {
  const [confirm, setConfirm] = useState<{ ticketKey?: string; repositoryId?: number }>()
  const [chosen, setChosen] = useState<Record<string, string>>({})
  const visible = tickets.filter((ticket) => !ticket.dismissed)
  const dismissed = tickets.filter((ticket) => ticket.dismissed)
  const ranked = visible.filter((ticket) => ticket.rank).sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0))
  const rest = visible.filter((ticket) => !ticket.rank)

  const card = (ticket: WatchedTicket) => (
    <li key={ticket.ticketKey} className={`ticket-watch__card${ticket.slaBreached ? ' ticket-watch__card--breached' : ''}`}>
      <div className="ticket-watch__head">
        {ticket.rank && <span className="ticket-watch__order" aria-label={`Número ${ticket.rank} en el orden de abordaje`}>{ticket.rank}</span>}
        <span className="ticket-watch__project">{ticket.projectKey}</span>
        <a href={`${JIRA_BROWSE}${ticket.ticketKey}`} target="_blank" rel="noreferrer">{ticket.ticketKey}</a>
        <span className="ticket-watch__chip">{ticket.status}</span>
        {ticket.slaText && <span className={`ticket-watch__sla${ticket.slaBreached ? ' ticket-watch__sla--breached' : ''}`}>{ticket.slaText}</span>}
      </div>
      <p className="ticket-watch__summary">{ticket.summary}</p>
      <p className="ticket-watch__reason">{STATE_LABEL[ticket.state]}: {ticket.reason}</p>
      {ticket.blockers.length > 0 && (
        <p className="ticket-watch__blockers">
          {ticket.state === 'blocked_deploy' || ticket.state === 'blocked_customer' ? 'Depende de:' : 'Falta confirmar:'} {ticket.blockers.map((blocker) => <code key={blocker}>{blocker}</code>)}
        </p>
      )}
      <div className="ticket-watch__tools">
        {ticket.openTask ? (
          <span className="ticket-watch__task">{TASK_LABEL[ticket.openTask.status as keyof typeof TASK_LABEL] ?? ticket.openTask.status}{ticket.openTask.agent && ` · ${ticket.openTask.agent}`}</span>
        ) : !ticket.dismissed && (
          <span className="ticket-watch__handoff">
            <select
              aria-label={`Portal de ${ticket.ticketKey}`}
              value={chosen[ticket.ticketKey] ?? (ticket.suggestedRepositoryId ? String(ticket.suggestedRepositoryId) : '')}
              onChange={(event) => setChosen((state) => ({ ...state, [ticket.ticketKey]: event.target.value }))}
            >
              <option value="">Portal…</option>
              {portals.map((portal) => <option key={portal.id} value={portal.id}>{portal.name}</option>)}
            </select>
            <Button
              variant="success"
              disabled={!(chosen[ticket.ticketKey] || ticket.suggestedRepositoryId)}
              onClick={() => setConfirm({ ticketKey: ticket.ticketKey, repositoryId: Number(chosen[ticket.ticketKey] || ticket.suggestedRepositoryId) })}
            >
              Entregar al equipo
            </Button>
          </span>
        )}
        {ticket.dismissed ? (
          <Button variant="ghost" onClick={() => onUpdate(ticket.ticketKey, { restore: true })}>Restaurar</Button>
        ) : (
          <>
            <RankInput key={`${ticket.ticketKey}-${ticket.rank ?? 'x'}`} ticket={ticket} onUpdate={onUpdate} />
            <Button variant="ghost" onClick={() => onUpdate(ticket.ticketKey, { dismiss: true })}>Descartar</Button>
          </>
        )}
      </div>
    </li>
  )

  return (
    <section className="ticket-watch" aria-label="Estado de tus tickets">
      <div className="ticket-watch__bar">
        <Button variant="success" onClick={onRun} disabled={status.running}>{status.running ? 'Recorriendo…' : 'Recorrer ahora'}</Button>
        <p className="ticket-watch__status">
          {status.running
            ? status.progress
            : status.lastRunAt
              ? `Último recorrido ${ago(status.lastRunAt)}: ${status.lastCount ?? 0} tickets${status.lastCostUsd !== undefined ? ` · $${status.lastCostUsd.toFixed(3)}` : ''}`
              : 'Aún no se ha recorrido. El Todero lee tus tickets abiertos, sus comentarios y su SLA, y los ubica según los títulos de los comentarios finales.'}
        </p>
        {status.lastError && <p className="ticket-watch__error" role="alert">{status.lastError}</p>}
      </div>

      {ranked.length > 0 && (
        <div className="ticket-watch__group ticket-watch__group--order">
          <h3>Orden de abordaje <span>{ranked.length}</span></h3>
          <p className="ticket-watch__hint">Los atiendes en este orden; el número más bajo va primero.</p>
          <div>
            <Button variant="success" onClick={() => setConfirm({})}>Entregar los {ranked.length} al equipo, en orden</Button>
          </div>
          <ul>{ranked.map(card)}</ul>
        </div>
      )}

      {GROUPS.map((group) => {
        const items = rest.filter(group.pick)
        if (items.length === 0) return null
        return (
          <div key={group.id} className="ticket-watch__group">
            <h3>{group.title} <span>{items.length}</span></h3>
            <p className="ticket-watch__hint">{group.hint}</p>
            <ul>{items.map(card)}</ul>
          </div>
        )
      })}

      {dismissed.length > 0 && (
        <details className="ticket-watch__dismissed">
          <summary>Descartados ({dismissed.length}): vuelven solos si el ticket cambia en Jira</summary>
          <ul>{dismissed.map(card)}</ul>
        </details>
      )}

      <ConfirmDialog
        open={confirm !== undefined}
        title={confirm?.ticketKey ? `Entregar ${confirm.ticketKey} al equipo` : `Entregar ${ranked.length} tickets al equipo`}
        confirmLabel="Entregar y empezar"
        onCancel={() => setConfirm(undefined)}
        onConfirm={() => {
          const current = confirm
          setConfirm(undefined)
          if (current?.ticketKey) void onHandOff(current.ticketKey, current.repositoryId)
          else void onHandOffRanked()
        }}
      >
        Un orquestador libre tomará {confirm?.ticketKey ? 'este ticket' : 'los tickets, uno por portal a la vez y en el orden que numeraste'}: cortará <code>feature/&lt;CLAVE&gt;</code> desde la rama de producción del portal (el árbol debe estar limpio), moverá el ticket con «Agente inicia a trabajar» si está Abierto y trabajará sin hacer commit ni push. Te avisará en el chat cuando termine o necesite algo.
      </ConfirmDialog>
    </section>
  )
}
