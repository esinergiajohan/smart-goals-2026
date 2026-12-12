import { useState } from 'react'
import type { Agent, AgentsOverview, AgentTask, QueueBlock } from '../../../types/agents.ts'
import { Button } from '../../01-atoms/button/Button.tsx'
import { Input } from '../../01-atoms/input/Input.tsx'
import { Switch } from '../../01-atoms/switch/Switch.tsx'
import './agent-queue.scss'

const SOURCE = { jira: 'Jira', slack: 'Slack', manual: 'Manual', demo: 'Demo' } as const
const PRIORITY = ['Normal', 'Alta', 'SLA'] as const
const KIND = { code: 'Código', client_followup: 'Cliente', sla_config: 'Config. SLA' } as const

const blockText = (block?: QueueBlock) => {
  if (!block) return 'Entra en el próximo turno libre'
  if (block.reason === 'portal_busy') return `Espera: ${block.byAgent} está en este portal${block.byTicket ? ` (${block.byTicket})` : ''}`
  if (block.reason === 'needs_portal') return 'Falta el portal: asígnalo aquí para que un agente lo tome'
  if (block.reason === 'portal_held') return 'Espera: tú estás trabajando en este portal'
  return 'Espera: todos los orquestadores están ocupados'
}

interface AgentQueueProps {
  overview: AgentsOverview
  agentsById: Map<number, Agent>
  onAdd: (task: { title: string; ticketKey?: string; repositoryId?: number; priority: number }) => Promise<boolean>
  onAction: (taskId: number, action: 'cancel' | 'take' | 'resume' | 'unapprove' | 'complete' | 'refresh') => void
  onApprove: (taskIds: number[]) => Promise<boolean>
  onHold: (repositoryId: number, held: boolean) => void
  onPaste: (ticket: string, repositoryId?: number, urgent?: boolean) => Promise<boolean>
  onPortal: (taskId: number, repositoryId: number) => void
}

export function AgentQueue({ overview, agentsById, onAdd, onAction, onApprove, onHold, onPaste, onPortal }: AgentQueueProps) {
  const [title, setTitle] = useState('')
  const [ticketKey, setTicketKey] = useState('')
  const [repositoryId, setRepositoryId] = useState('')
  const [priority, setPriority] = useState('0')
  const [pasted, setPasted] = useState('')
  const [pastedPortal, setPastedPortal] = useState('')
  const [pastedUrgent, setPastedUrgent] = useState(false)
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const proposed = overview.tasks.filter((task) => task.status === 'proposed').sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const selected = proposed.filter((task) => picked.has(task.id)).map((task) => task.id)
  const queued = overview.tasks.filter((task) => task.status === 'queued').sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
  const active = overview.tasks.filter((task) => task.status === 'running' || task.status === 'waiting_user')
  const inCloud = overview.tasks.filter((task) => task.status === 'waiting_cloud')
  const recent = overview.tasks.filter((task) => ['done', 'failed', 'handed_off'].includes(task.status)).slice(-8).reverse()
  const held = new Set(overview.holds.map((hold) => hold.repositoryId))

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    const ok = await onAdd({
      title: title.trim(),
      priority: Number(priority),
      ...(ticketKey.trim() && { ticketKey: ticketKey.trim() }),
      ...(repositoryId && { repositoryId: Number(repositoryId) }),
    })
    if (ok) {
      setTitle('')
      setTicketKey('')
    }
  }

  const toggle = (id: number, checked: boolean) =>
    setPicked((current) => {
      const next = new Set(current)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })

  const approve = async (ids: number[]) => {
    if (ids.length && (await onApprove(ids))) setPicked(new Set())
  }

  const paste = async (event: React.FormEvent) => {
    event.preventDefault()
    if (await onPaste(pasted.trim(), pastedPortal ? Number(pastedPortal) : undefined, pastedUrgent)) setPasted('')
  }

  const row = (task: AgentTask, waiting: boolean) => (
    <li key={task.id} className="agent-queue__item">
      <div>
        <p className="agent-queue__title">
          {waiting && <span className="agent-queue__position">#{task.position}</span>}
          {task.ticketKey && <strong>{task.ticketKey}</strong>} {task.title}
        </p>
        <p className="agent-queue__meta">
          {SOURCE[task.source]} · {KIND[task.kind]} ·{' '}
          {task.portal ?? (task.status === 'proposed' || task.status === 'queued' || task.status === 'waiting_user' ? (
            <select className="agent-queue__portal" aria-label={`Portal de ${task.ticketKey ?? task.title}`} value="" onChange={(event) => onPortal(task.id, Number(event.target.value))}>
              <option value="">Asignar portal…</option>
              {overview.portals.map((portal) => <option key={portal.id} value={portal.id}>{portal.name}</option>)}
            </select>
          ) : 'sin portal')}
          {task.priority > 0 && <span className={`agent-queue__priority agent-queue__priority--${task.priority}`}>{PRIORITY[task.priority]}</span>}
          {' · '}
          {waiting ? blockText(task.blockedBy) : `${(task.agentId && agentsById.get(task.agentId)?.name) ?? 'Agente'} · ${task.phase ?? task.status}`}
        </p>
      </div>
      <div className="agent-queue__actions">
        {task.status === 'queued' && <Button variant="ghost" onClick={() => onAction(task.id, 'unapprove')}>Devolver</Button>}
        <Button variant="ghost" onClick={() => onAction(task.id, 'take')}>Lo tomo yo</Button>
        <Button variant="ghost" onClick={() => onAction(task.id, 'cancel')}>Cancelar</Button>
      </div>
    </li>
  )

  const proposal = (task: AgentTask) => (
    <li key={task.id} className="agent-queue__item">
      <label className="agent-queue__pick">
        <input type="checkbox" checked={picked.has(task.id)} onChange={(event) => toggle(task.id, event.target.checked)} aria-label={`Elegir ${task.ticketKey ?? task.title}`} />
        <div>
          <p className="agent-queue__title">
            {task.ticketKey && <strong>{task.ticketKey}</strong>} {task.title}
          </p>
          <p className="agent-queue__meta">
            {SOURCE[task.source]}
            {task.phase && ` · ${task.phase}`}
            {task.priority > 0 && <span className={`agent-queue__priority agent-queue__priority--${task.priority}`}>{PRIORITY[task.priority]}</span>}
            {' · '}
            {task.portal ?? (
              <select className="agent-queue__portal" aria-label={`Portal de ${task.ticketKey ?? task.title}`} value="" onChange={(event) => onPortal(task.id, Number(event.target.value))}>
                <option value="">Asignar portal…</option>
                {overview.portals.map((portal) => <option key={portal.id} value={portal.id}>{portal.name}</option>)}
              </select>
            )}
          </p>
        </div>
      </label>
      <div className="agent-queue__actions">
        <Button variant="success" onClick={() => void approve([task.id])}>Pasar</Button>
        <Button variant="ghost" onClick={() => onAction(task.id, 'take')}>Lo tomo yo</Button>
        <Button variant="ghost" onClick={() => onAction(task.id, 'cancel')}>Descartar</Button>
      </div>
    </li>
  )

  return (
    <section className="agent-queue" aria-labelledby="agent-queue-title">
      <div className="agent-queue__column">
        <h3 id="agent-queue-title">Por aprobar ({proposed.length})</h3>
        <p className="agent-queue__meta">Lo nuevo y lo asignado a ti en Jira, y lo que agregues a mano. Nada se ejecuta hasta que lo pases.</p>
        {proposed.length > 0 && (
          <div className="agent-queue__bulk">
            <label className="agent-queue__pick">
              <input
                type="checkbox"
                checked={selected.length === proposed.length}
                onChange={(event) => setPicked(event.target.checked ? new Set(proposed.map((task) => task.id)) : new Set())}
              />
              Elegir todos
            </label>
            <Button variant="success" onClick={() => void approve(selected)} disabled={!selected.length}>
              Pasar a ejecución ({selected.length})
            </Button>
          </div>
        )}
        <ul className="agent-queue__list">{proposed.map(proposal)}</ul>
        {proposed.length === 0 && <p className="agent-queue__empty">No hay nada por aprobar.</p>}

        <h3>En curso ({active.length})</h3>
        <ul className="agent-queue__list">{active.map((task) => row(task, false))}</ul>
        {active.length === 0 && <p className="agent-queue__empty">Ningún agente está trabajando ahora.</p>}

        <h3>En la nube ({inCloud.length})</h3>
        <p className="agent-queue__meta">ia-dev trabaja en GitHub con la API de esinergia. Los reviso sin IA cada 5 min y el agente vuelve solo si ia-dev se bloquea o cuando quede en develop.</p>
        <ul className="agent-queue__list">
          {inCloud.map((task) => (
            <li key={task.id} className="agent-queue__item">
              <div>
                <p className="agent-queue__title">{task.ticketKey && <strong>{task.ticketKey}</strong>} {task.title}</p>
                <p className="agent-queue__meta">{task.portal ?? 'sin portal'} · {task.phase ?? 'En la nube'}</p>
              </div>
              <div className="agent-queue__actions">
                <Button variant="ghost" onClick={() => onAction(task.id, 'refresh')}>Revisar ahora</Button>
                <Button variant="ghost" onClick={() => onAction(task.id, 'take')}>Lo tomo yo</Button>
                <Button variant="ghost" onClick={() => onAction(task.id, 'complete')}>Terminar</Button>
              </div>
            </li>
          ))}
        </ul>
        {inCloud.length === 0 && <p className="agent-queue__empty">Nada en la nube ahora.</p>}

        <h3>En cola ({queued.length})</h3>
        <ul className="agent-queue__list">{queued.map((task) => row(task, true))}</ul>
        {queued.length === 0 && <p className="agent-queue__empty">La cola está vacía.</p>}

        {recent.length > 0 && (
          <>
            <h3>Recientes</h3>
            <ul className="agent-queue__list">
              {recent.map((task) => (
                <li key={task.id} className="agent-queue__item">
                  <div>
                    <p className="agent-queue__title">{task.ticketKey && <strong>{task.ticketKey}</strong>} {task.title}</p>
                    <p className="agent-queue__meta">
                      {task.status === 'done' ? 'Lista para tu revisión' : task.status === 'failed' ? 'Falló' : 'La tomaste tú'}
                      {task.branch && ` · ${task.branch}`}
                      {task.error && ` · ${task.error}`}
                    </p>
                  </div>
                  {task.status === 'failed' && (
                    <div className="agent-queue__actions">
                      <Button variant="ghost" onClick={() => onAction(task.id, 'resume')}>Reintentar</Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      <div className="agent-queue__column">
        <h3>Portales que estoy usando</h3>
        <p className="agent-queue__meta">Marca un portal cuando trabajes en él: los tickets nuevos de ese portal esperan.</p>
        <ul className="agent-queue__holds">
          {overview.portals.map((portal) => (
            <li key={portal.id}>
              <Switch checked={held.has(portal.id)} onChange={(checked) => onHold(portal.id, checked)}>{portal.name}</Switch>
            </li>
          ))}
        </ul>

        <h3>Agregar tickets por clave</h3>
        <p className="agent-queue__meta">Uno o varios (PSE-3305, PSE-3306 o enlaces). Quedan en «Por aprobar» y te digo a quién están asignados en Jira.</p>
        <form className="agent-queue__form" onSubmit={paste}>
          <Input aria-label="Claves o enlaces de los tickets" placeholder="PSE-3305 PSE-3306 o enlaces de Jira" value={pasted} onChange={(event) => setPasted(event.target.value)} required />
          <select aria-label="Portal del ticket pegado" value={pastedPortal} onChange={(event) => setPastedPortal(event.target.value)}>
            <option value="">Portal: el de su card o sin portal</option>
            {overview.portals.map((portal) => <option key={portal.id} value={portal.id}>{portal.name}</option>)}
          </select>
          <Switch checked={pastedUrgent} onChange={setPastedUrgent}>Urgente</Switch>
          <Button type="submit" variant="success" disabled={!pasted.trim()}>Agregar a por aprobar</Button>
        </form>

        <h3>Agregar una tarea</h3>
        <form className="agent-queue__form" onSubmit={submit}>
          <Input aria-label="Descripción de la tarea" placeholder="Qué hay que hacer" value={title} onChange={(event) => setTitle(event.target.value)} required maxLength={300} />
          <Input aria-label="Ticket de Jira" placeholder="Ticket (opcional), ej. PSE-3240" value={ticketKey} onChange={(event) => setTicketKey(event.target.value)} />
          <select aria-label="Portal" value={repositoryId} onChange={(event) => setRepositoryId(event.target.value)}>
            <option value="">Sin portal</option>
            {overview.portals.map((portal) => <option key={portal.id} value={portal.id}>{portal.name}</option>)}
          </select>
          <select aria-label="Prioridad" value={priority} onChange={(event) => setPriority(event.target.value)}>
            {PRIORITY.map((label, index) => <option key={label} value={index}>{label}</option>)}
          </select>
          <Button type="submit" variant="success" disabled={!title.trim()}>Agregar a por aprobar</Button>
        </form>
      </div>
    </section>
  )
}
