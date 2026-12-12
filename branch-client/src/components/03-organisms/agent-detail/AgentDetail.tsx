import { useEffect, useRef, useState } from 'react'
import type { Agent, AgentMessage, AgentTask } from '../../../types/agents.ts'
import { formatElapsed, formatTokens } from '../../../utils/agents.ts'
import { useNow } from '../../../hooks/useAgents.ts'
import { Button } from '../../01-atoms/button/Button.tsx'
import './agent-detail.scss'

const JIRA_BROWSE = 'https://esinergia.atlassian.net/browse/'
const TASK_STATUS = {
  proposed: 'Por aprobar',
  queued: 'En cola',
  running: 'En curso',
  waiting_user: 'Esperándote',
  waiting_cloud: 'En la nube',
  handed_off: 'La tomaste tú',
  done: 'Terminada',
  failed: 'Falló',
  cancelled: 'Cancelada',
} as const

interface AgentDetailProps {
  agent?: Agent
  task?: AgentTask
  messages: AgentMessage[]
  agentsById: Map<number, Agent>
  onAction: (taskId: number, action: 'cancel' | 'take' | 'complete' | 'resume') => void
  onSend: (body: string, taskId?: number) => Promise<boolean>
  onRead: () => void
  onTodero: () => void
}

export function AgentDetail({ agent, task, messages, agentsById, onAction, onSend, onRead, onTodero }: AgentDetailProps) {
  const now = useNow()
  const [draft, setDraft] = useState('')
  const endRef = useRef<HTMLDivElement>(null)
  const unread = messages.some((message) => message.unread)

  useEffect(() => {
    const log = endRef.current?.parentElement
    if (log) log.scrollTop = log.scrollHeight
  }, [messages.length, agent?.id])

  if (!agent) return <section className="agent-detail agent-detail--empty">Selecciona un agente en la oficina o en la lista del equipo.</section>

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!draft.trim()) return
    if (await onSend(draft.trim(), task?.id)) setDraft('')
  }

  return (
    <section className="agent-detail" style={{ '--agent-color': agent.color } as React.CSSProperties} aria-labelledby="agent-detail-title">
      <header className="agent-detail__header">
        <h2 id="agent-detail-title">{agent.name}</h2>
        <p>{agent.role} · <code>{agent.definition}</code></p>
        <p className="agent-detail__stats">Nivel {agent.level} · {agent.xp} XP · {agent.tasksDone} tareas</p>
      </header>

      {task ? (
        <div className="agent-detail__task">
          <p className="agent-detail__task-title">
            {task.ticketKey && (
              <a href={`${JIRA_BROWSE}${task.ticketKey}`} target="_blank" rel="noreferrer">{task.ticketKey}</a>
            )}{' '}
            {task.title}
          </p>
          <p className="agent-detail__meta">
            {TASK_STATUS[task.status]}
            {task.portal && ` · ${task.portal}`}
            {task.startedAt && ` · ${formatElapsed(task.startedAt, now)}`}
            {task.phase && ` · ${task.phase}`}
          </p>
          {task.branch && <p className="agent-detail__meta">Rama: <code>{task.branch}</code> · sin commit ni push</p>}
          {task.inputTokens + task.outputTokens + task.cacheTokens > 0 && (
            <p className="agent-detail__meta">
              Tokens: {formatTokens(task.inputTokens)} ent · {formatTokens(task.outputTokens)} sal · {formatTokens(task.cacheTokens)} caché · ${task.costUsd.toFixed(2)}
            </p>
          )}
          {task.error && <p className="agent-detail__meta agent-detail__meta--error">{task.error}</p>}
          {task.collaborators.length > 0 && <p className="agent-detail__meta">Con: {task.collaborators.join(', ')}</p>}
          <div className="agent-detail__actions">
            {task.status === 'waiting_user' && <Button variant="success" onClick={() => onAction(task.id, 'resume')}>Reanudar</Button>}
            <Button onClick={() => onAction(task.id, 'take')}>Lo tomo yo</Button>
            <Button onClick={() => onAction(task.id, 'complete')}>Marcar hecha</Button>
            <Button variant="ghost" onClick={() => onAction(task.id, 'cancel')}>Cancelar</Button>
          </div>
        </div>
      ) : (
        <p className="agent-detail__meta">{agent.activity ?? (agent.status === 'idle' ? 'Sin tarea asignada.' : 'Apoyando a otro agente.')}</p>
      )}

      {agent.slug === 'todero' && (
        <div className="agent-detail__actions">
          <Button variant="success" onClick={onTodero} disabled={agent.status === 'working'}>
            {agent.status === 'working' ? 'Recorriendo…' : 'Recorrer mis tickets ahora'}
          </Button>
        </div>
      )}

      <div className="agent-detail__chat">
        <div className="agent-detail__chat-head">
          <h3>Chat</h3>
          {unread && <Button variant="ghost" onClick={onRead}>Marcar leído</Button>}
        </div>
        <div className="agent-detail__messages" role="log" aria-live="polite" aria-label={`Mensajes de ${agent.name}`}>
          {messages.length === 0 && <p className="agent-detail__meta">Aún no hay mensajes.</p>}
          {messages.map((message) => (
            <p key={message.id} className={`agent-detail__message agent-detail__message--${message.role}${message.kind === 'handoff' ? ' agent-detail__message--handoff' : ''}`}>
              <strong>
                {message.role === 'user' ? 'Tú' : message.role === 'system' ? 'Sistema' : (message.agentId && agentsById.get(message.agentId)?.name) || 'Agente'}
                {message.kind === 'handoff' && ' · te lo delega'}
              </strong>
              {message.body}
            </p>
          ))}
          <div ref={endRef} />
        </div>
        <form className="agent-detail__form" onSubmit={submit}>
          <label className="visually-hidden" htmlFor="agent-chat-input">Mensaje para {agent.name}</label>
          <textarea
            id="agent-chat-input"
            rows={2}
            value={draft}
            placeholder={task ? `Responder a ${agent.name}…` : 'Mensaje general…'}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) submit(event)
            }}
          />
          <Button type="submit" variant="success" disabled={!draft.trim()}>Enviar</Button>
        </form>
      </div>
    </section>
  )
}
