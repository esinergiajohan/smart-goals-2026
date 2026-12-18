import { useState } from 'react'
import type { AgentsOverview } from '../../../types/agents.ts'
import { Button } from '../../01-atoms/button/Button.tsx'
import { Input } from '../../01-atoms/input/Input.tsx'
import { Switch } from '../../01-atoms/switch/Switch.tsx'
import { DeliveryPanel } from '../delivery-panel/DeliveryPanel.tsx'
import './agent-queue.scss'

const PRIORITY = ['Normal', 'Alta', 'SLA'] as const

interface AgentQueueProps {
  overview: AgentsOverview
  onAdd: (task: { title: string; ticketKey?: string; repositoryId?: number; priority: number }) => Promise<boolean>
  onAction: (taskId: number, action: 'resume') => void
  onHold: (repositoryId: number, held: boolean) => void
  onDeliver: (taskId: number, step: 'plan' | 'promote') => void
  onConfirmDelivery: (taskId: number, hash: string, message: string) => void
}

export function AgentQueue({ overview, onAdd, onAction, onHold, onDeliver, onConfirmDelivery }: AgentQueueProps) {
  const [title, setTitle] = useState('')
  const [ticketKey, setTicketKey] = useState('')
  const [repositoryId, setRepositoryId] = useState('')
  const [priority, setPriority] = useState('0')
  const recent = overview.tasks.filter((task) => ['done', 'failed', 'handed_off', 'cancelled'].includes(task.status)).slice(-12).reverse()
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

  const label = { done: 'Lista para tu revisión', failed: 'Falló', handed_off: 'La tomaste tú', cancelled: 'Descartada o cancelada' } as const

  return (
    <section className="agent-queue" aria-labelledby="agent-queue-title">
      <div className="agent-queue__column">
        <h3 id="agent-queue-title">Recientes</h3>
        {recent.length === 0 && <p className="agent-queue__empty">Todavía no hay tareas terminadas.</p>}
        <ul className="agent-queue__list">
          {recent.map((task) => (
            <li key={task.id} className="agent-queue__item">
              <div>
                <p className="agent-queue__title">{task.ticketKey && <strong>{task.ticketKey}</strong>} {task.title}</p>
                <p className="agent-queue__meta">
                  {label[task.status as keyof typeof label] ?? task.status}
                  {task.branch && ` · ${task.branch}`}
                  {task.error && ` · ${task.error}`}
                </p>
                {task.status === 'done' && task.ticketKey && task.repositoryId && (
                  <DeliveryPanel
                    delivery={overview.deliveries.find((delivery) => delivery.taskId === task.id)}
                    onPlan={() => onDeliver(task.id, 'plan')}
                    onConfirm={(hash, message) => onConfirmDelivery(task.id, hash, message)}
                    onPromote={() => onDeliver(task.id, 'promote')}
                  />
                )}
              </div>
              {task.status === 'failed' && (
                <div className="agent-queue__actions">
                  <Button variant="ghost" onClick={() => onAction(task.id, 'resume')}>Reintentar</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>

      <div className="agent-queue__column">
        <h3>Portales que estoy usando</h3>
        <p className="agent-queue__meta">Marca un portal cuando trabajes en él: los tickets aprobados de ese portal esperan.</p>
        <ul className="agent-queue__holds">
          {overview.portals.map((portal) => (
            <li key={portal.id}>
              <Switch checked={held.has(portal.id)} onChange={(checked) => onHold(portal.id, checked)}>{portal.name}</Switch>
            </li>
          ))}
        </ul>

        <h3>Agregar una tarea sin ticket</h3>
        <p className="agent-queue__meta">Queda en «Por aprobar» del flujo de tickets.</p>
        <form className="agent-queue__form" onSubmit={submit}>
          <Input aria-label="Descripción de la tarea" placeholder="Qué hay que hacer" value={title} onChange={(event) => setTitle(event.target.value)} required maxLength={300} />
          <Input aria-label="Ticket de Jira" placeholder="Ticket (opcional), ej. PSE-3240" value={ticketKey} onChange={(event) => setTicketKey(event.target.value)} />
          <select aria-label="Portal" value={repositoryId} onChange={(event) => setRepositoryId(event.target.value)}>
            <option value="">Sin portal</option>
            {overview.portals.map((portal) => <option key={portal.id} value={portal.id}>{portal.name}</option>)}
          </select>
          <select aria-label="Prioridad" value={priority} onChange={(event) => setPriority(event.target.value)}>
            {PRIORITY.map((name, index) => <option key={name} value={index}>{name}</option>)}
          </select>
          <Button type="submit" variant="success" disabled={!title.trim()}>Agregar a por aprobar</Button>
        </form>
      </div>
    </section>
  )
}
