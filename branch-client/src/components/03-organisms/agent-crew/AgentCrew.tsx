import type { Agent, AgentTask } from '../../../types/agents.ts'
import { formatElapsed } from '../../../utils/agents.ts'
import { classNames } from '../../../utils/classNames.ts'
import { useNow } from '../../../hooks/useAgents.ts'
import './agent-crew.scss'

const STATUS_LABEL = { idle: 'Libre', working: 'Trabajando', waiting_user: 'Te necesita' } as const

interface AgentCrewProps {
  agents: Agent[]
  tasks: AgentTask[]
  selectedId?: number
  unreadByAgent: Map<number, number>
  onSelect: (id: number) => void
}

export function AgentCrew({ agents, tasks, selectedId, unreadByAgent, onSelect }: AgentCrewProps) {
  const now = useNow()
  const working = agents.filter((agent) => agent.status !== 'idle').length

  return (
    <section className="agent-crew" aria-labelledby="agent-crew-title">
      <h2 className="agent-crew__title" id="agent-crew-title">
        Equipo <span>{working} activos de {agents.length}</span>
      </h2>
      <ul className="agent-crew__list">
        {agents.map((agent) => {
          const task = tasks.find((item) => item.id === (agent.currentTaskId ?? agent.helpingTaskId))
          const unread = unreadByAgent.get(agent.id) ?? 0
          return (
            <li key={agent.id}>
              <button
                type="button"
                className={classNames('agent-crew__item', agent.id === selectedId && 'agent-crew__item--selected')}
                style={{ '--agent-color': agent.color } as React.CSSProperties}
                aria-pressed={agent.id === selectedId}
                onClick={() => onSelect(agent.id)}
              >
                <span className="agent-crew__avatar" aria-hidden="true">{agent.name[0]}</span>
                <span className="agent-crew__text">
                  <span className="agent-crew__name">
                    {agent.name}
                    {unread > 0 && <span className="agent-crew__unread" aria-label={`${unread} mensajes sin leer`}>{unread}</span>}
                  </span>
                  <span className={classNames('agent-crew__status', `agent-crew__status--${agent.status}`)}>
                    {STATUS_LABEL[agent.status]}
                    {task?.startedAt && agent.status !== 'idle' && ` · ${formatElapsed(task.startedAt, now)}`}
                  </span>
                  <span className="agent-crew__xp" role="progressbar" aria-label={`Experiencia de ${agent.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(agent.levelProgress * 100)}>
                    <span style={{ width: `${Math.round(agent.levelProgress * 100)}%` }} />
                  </span>
                </span>
                <span className="agent-crew__level">LV {agent.level}</span>
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
