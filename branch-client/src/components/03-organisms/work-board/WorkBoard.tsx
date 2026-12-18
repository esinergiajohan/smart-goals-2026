import { type ReactNode, useState } from 'react'
import type { Agent, AgentsOverview, AgentTask, QueueBlock } from '../../../types/agents.ts'
import type { RepositoryDraft } from '../../../services/repositories.ts'
import { classNames } from '../../../utils/classNames.ts'
import { Button } from '../../01-atoms/button/Button.tsx'
import { Input } from '../../01-atoms/input/Input.tsx'
import { RepositoryForm } from '../../02-molecules/repository-form/RepositoryForm.tsx'
import './work-board.scss'

type Action = 'cancel' | 'take' | 'unapprove' | 'complete' | 'refresh'

interface WorkBoardProps {
  overview: AgentsOverview
  agentsById: Map<number, Agent>
  onApprove: (taskIds: number[]) => Promise<boolean>
  onAction: (taskId: number, action: Action) => void
  onPortal: (taskId: number, repositoryId: number) => void
  onAddPortal: (taskId: number, draft: RepositoryDraft) => Promise<boolean>
  onPaste: (tickets: string) => Promise<boolean>
  onSelectAgent: (agentId: number) => void
  leading?: ReactNode
}

const waitText = (block?: QueueBlock) => {
  if (!block) return 'Arranca en el próximo turno'
  if (block.reason === 'portal_busy') return `Espera: ${block.byAgent} está en este portal${block.byTicket ? ` (${block.byTicket})` : ''}`
  if (block.reason === 'needs_portal') return 'Falta el portal'
  if (block.reason === 'portal_held') return 'Espera: tú estás en este portal'
  return 'Espera: todos los orquestadores están ocupados'
}

const ADD_PORTAL = 'add'

const byCreated = (a: AgentTask, b: AgentTask) => a.createdAt.localeCompare(b.createdAt)

export function WorkBoard({ overview, agentsById, onApprove, onAction, onPortal, onAddPortal, onPaste, onSelectAgent, leading }: WorkBoardProps) {
  const [picked, setPicked] = useState<Set<number>>(new Set())
  const [addingFor, setAddingFor] = useState<number>()
  const [pasted, setPasted] = useState('')
  const tasks = overview.tasks
  const proposed = tasks.filter((task) => task.status === 'proposed').sort(byCreated)
  const queued = tasks.filter((task) => task.status === 'queued').sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
  const working = tasks.filter((task) => task.status === 'running' || task.status === 'waiting_user')
  const inCloud = tasks.filter((task) => task.status === 'waiting_cloud')
  const selected = proposed.filter((task) => picked.has(task.id)).map((task) => task.id)
  const autorun = overview.ingest.autorun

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
    if (await onPaste(pasted.trim())) setPasted('')
  }

  const portalPicker = (task: AgentTask) =>
    task.portal ?? (
      <select
        className="work-board__portal"
        aria-label={`Portal de ${task.ticketKey ?? task.title}`}
        value={addingFor === task.id ? ADD_PORTAL : ''}
        onChange={(event) => {
          if (event.target.value === ADD_PORTAL) setAddingFor(task.id)
          else if (event.target.value) onPortal(task.id, Number(event.target.value))
        }}
      >
        <option value="">Asignar portal…</option>
        {overview.portals.map((portal) => <option key={portal.id} value={portal.id}>{portal.name}</option>)}
        <option value={ADD_PORTAL}>+ Agregar repositorio…</option>
      </select>
    )

  const portalForm = (task: AgentTask) =>
    !task.portal && addingFor === task.id && (
      <RepositoryForm
        onSubmit={async (draft) => {
          if (await onAddPortal(task.id, draft)) setAddingFor(undefined)
        }}
        onCancel={() => setAddingFor(undefined)}
      />
    )

  const heading = (task: AgentTask) => (
    <p className="work-board__title">
      {task.ticketKey && <strong>{task.ticketKey}</strong>} <span>{task.title}</span>
    </p>
  )

  return (
    <section className="work-board" aria-labelledby="work-board-title">
      <header className="work-board__header">
        <h2 id="work-board-title">Flujo de tickets</h2>
        <form className="work-board__add" onSubmit={paste}>
          <Input aria-label="Claves o enlaces de tickets para revisar" placeholder="Agregar por clave: PSE-3305 PSE-3306" value={pasted} onChange={(event) => setPasted(event.target.value)} required />
          <Button type="submit" disabled={!pasted.trim()}>Agregar</Button>
        </form>
      </header>

      <div className="work-board__lanes">
        {leading}
        <div className="work-board__lane work-board__lane--proposed">
          <div className="work-board__lane-head">
            <h3>Por aprobar <span>{proposed.length}</span></h3>
            {proposed.length > 0 && (
              <div className="work-board__bulk">
                <label>
                  <input type="checkbox" checked={selected.length === proposed.length} onChange={(event) => setPicked(event.target.checked ? new Set(proposed.map((task) => task.id)) : new Set())} />
                  Todos
                </label>
                <Button variant="success" onClick={() => void approve(selected)} disabled={!selected.length}>Pasar ({selected.length})</Button>
              </div>
            )}
          </div>
          <ul className="work-board__list">
            {proposed.map((task) => (
              <li key={task.id} className={classNames('work-board__card', picked.has(task.id) && 'work-board__card--picked')}>
                <label className="work-board__pick">
                  <input type="checkbox" checked={picked.has(task.id)} onChange={(event) => toggle(task.id, event.target.checked)} aria-label={`Elegir ${task.ticketKey ?? task.title}`} />
                  {heading(task)}
                </label>
                <p className="work-board__meta">{task.phase ?? 'Por aprobar'} · {portalPicker(task)}</p>
                {portalForm(task)}
                <div className="work-board__actions">
                  <Button variant="success" onClick={() => void approve([task.id])}>Pasar</Button>
                  <Button variant="ghost" onClick={() => onAction(task.id, 'take')}>Lo tomo yo</Button>
                  <Button variant="ghost" onClick={() => onAction(task.id, 'cancel')}>Descartar</Button>
                </div>
              </li>
            ))}
          </ul>
          {proposed.length === 0 && <p className="work-board__empty">Nada por aprobar. Lo nuevo de Jira llega aquí.</p>}
        </div>

        <div className="work-board__lane">
          <div className="work-board__lane-head">
            <h3>En cola <span>{queued.length}</span></h3>
          </div>
          {!autorun && queued.length > 0 && <p className="work-board__warning">«Ejecutar los aprobados» está apagado: no arrancan.</p>}
          <ul className="work-board__list">
            {queued.map((task) => (
              <li key={task.id} className="work-board__card">
                {heading(task)}
                <p className="work-board__meta">#{task.position} · {portalPicker(task)} · {waitText(task.blockedBy)}</p>
                {portalForm(task)}
                <div className="work-board__actions">
                  <Button variant="ghost" onClick={() => onAction(task.id, 'unapprove')}>Devolver</Button>
                  <Button variant="ghost" onClick={() => onAction(task.id, 'cancel')}>Cancelar</Button>
                </div>
              </li>
            ))}
          </ul>
          {queued.length === 0 && <p className="work-board__empty">Lo que apruebes espera aquí su turno.</p>}
        </div>

        <div className="work-board__lane">
          <div className="work-board__lane-head">
            <h3>Trabajando <span>{working.length}</span></h3>
          </div>
          <ul className="work-board__list">
            {working.map((task) => {
              const agent = task.agentId ? agentsById.get(task.agentId) : undefined
              return (
                <li key={task.id} className={classNames('work-board__card', task.status === 'waiting_user' && 'work-board__card--needs-you')}>
                  {heading(task)}
                  <p className="work-board__meta">
                    {task.status === 'waiting_user' && <strong className="work-board__badge">Te necesita</strong>} {agent?.name ?? 'Agente'} · {task.portal ?? 'sin portal'} · {task.phase ?? 'Trabajando'}
                  </p>
                  <div className="work-board__actions">
                    {agent && <Button variant="ghost" onClick={() => onSelectAgent(agent.id)}>Ver chat</Button>}
                    <Button variant="ghost" onClick={() => onAction(task.id, 'take')}>Lo tomo yo</Button>
                    <Button variant="ghost" onClick={() => onAction(task.id, 'cancel')}>Cancelar</Button>
                  </div>
                </li>
              )
            })}
          </ul>
          {working.length === 0 && <p className="work-board__empty">Ningún agente está trabajando.</p>}
        </div>

        <div className="work-board__lane">
          <div className="work-board__lane-head">
            <h3>En la nube <span>{inCloud.length}</span></h3>
          </div>
          <ul className="work-board__list">
            {inCloud.map((task) => (
              <li key={task.id} className="work-board__card">
                {heading(task)}
                <p className="work-board__meta">{task.portal ?? 'sin portal'} · {(task.phase ?? 'En la nube').replace(/^En la nube · /, '')}</p>
                <div className="work-board__actions">
                  <Button variant="ghost" onClick={() => onAction(task.id, 'refresh')}>Revisar ahora</Button>
                  <Button variant="ghost" onClick={() => onAction(task.id, 'take')}>Lo tomo yo</Button>
                  <Button variant="ghost" onClick={() => onAction(task.id, 'complete')}>Terminar</Button>
                </div>
              </li>
            ))}
          </ul>
          {inCloud.length === 0 && <p className="work-board__empty">ia-dev no tiene nada tuyo en GitHub. Se revisa sin IA cada 5 min.</p>}
        </div>
      </div>
    </section>
  )
}
