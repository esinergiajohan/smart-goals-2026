import { useMemo, useState } from 'react'
import { useAgents } from '../../../hooks/useAgents.ts'
import { usePendingAlerts } from '../../../hooks/usePendingAlerts.ts'
import { createRepository } from '../../../services/repositories.ts'
import type { AgentMessage } from '../../../types/agents.ts'
import { formatTokens } from '../../../utils/agents.ts'
import { classNames } from '../../../utils/classNames.ts'
import { Button } from '../../01-atoms/button/Button.tsx'
import { IngestBar } from '../../02-molecules/ingest-bar/IngestBar.tsx'
import { AgentCrew } from '../../03-organisms/agent-crew/AgentCrew.tsx'
import { AgentDetail } from '../../03-organisms/agent-detail/AgentDetail.tsx'
import { AgentOffice } from '../../03-organisms/agent-office/AgentOffice.tsx'
import { AgentQueue } from '../../03-organisms/agent-queue/AgentQueue.tsx'
import { MessageTemplates } from '../../03-organisms/message-templates/MessageTemplates.tsx'
import { EstimatorBoard } from '../../03-organisms/estimator-board/EstimatorBoard.tsx'
import { RankedLane, TicketDrawers } from '../../03-organisms/ticket-watch/TicketWatch.tsx'
import { TicketIntake } from '../../03-organisms/ticket-intake/TicketIntake.tsx'
import { ReleaseBoard } from '../../03-organisms/release-board/ReleaseBoard.tsx'
import { WorkBoard } from '../../03-organisms/work-board/WorkBoard.tsx'
import './agents.scss'

type Tab = 'estimates' | 'intake' | 'queue' | 'alerts' | 'release' | 'messages'

export function AgentsPage() {
  const { overview, error, run, api } = useAgents()
  const commentAlerts = usePendingAlerts()
  const [selectedId, setSelectedId] = useState<number>()
  const [tab, setTabState] = useState<Tab>(() => {
    const saved = window.localStorage.getItem('agents-tab')
    return saved === 'estimates' || saved === 'intake' || saved === 'queue' || saved === 'alerts' || saved === 'release' || saved === 'messages' ? saved : 'estimates'
  })
  const setTab = (next: Tab) => {
    window.localStorage.setItem('agents-tab', next)
    setTabState(next)
  }

  const agentsById = useMemo(() => new Map((overview?.agents ?? []).map((agent) => [agent.id, agent])), [overview])
  const selected = (selectedId && agentsById.get(selectedId)) || overview?.agents[0]
  const task = overview?.tasks.find((item) => item.id === (selected?.currentTaskId ?? selected?.helpingTaskId))

  const unreadByAgent = useMemo(() => {
    const counts = new Map<number, number>()
    for (const message of overview?.messages ?? []) {
      if (message.unread && message.agentId) counts.set(message.agentId, (counts.get(message.agentId) ?? 0) + 1)
    }
    return counts
  }, [overview])

  const unreadTotal = [...unreadByAgent.values()].reduce((sum, count) => sum + count, 0)
  const taskIds = new Set(overview?.tasks.filter((item) => item.agentId === selected?.id).map((item) => item.id))
  const thread: AgentMessage[] = (overview?.messages ?? []).filter(
    (message) => message.agentId === selected?.id || (message.taskId !== undefined && taskIds.has(message.taskId)),
  )
  const alerts = (overview?.messages ?? []).filter((message) => !message.agentId && !message.taskId).reverse()
  const hasDemo = overview?.tasks.some((item) => item.ticketKey?.startsWith('DEMO-')) ?? false
  const usage = (overview?.tasks ?? []).reduce(
    (sum, item) => ({ input: sum.input + item.inputTokens, output: sum.output + item.outputTokens, cache: sum.cache + item.cacheTokens, cost: sum.cost + item.costUsd }),
    { input: 0, output: 0, cache: 0, cost: 0 },
  )
  const waiting = overview?.agents.filter((agent) => agent.status === 'waiting_user').length ?? 0


  const tabs: Array<{ id: Tab; label: string; count?: number }> = [
    { id: 'estimates', label: 'Estimator', count: (overview?.estimates.filter((item) => !item.done && item.state === 'active').length ?? 0) + (overview?.estimator.estimating.length ?? 0) },
    { id: 'intake', label: 'Recepción', count: overview?.intake.filter((item) => item.stage === 'pending').length },
    { id: 'queue', label: 'Recientes y portales' },
    { id: 'alerts', label: 'Avisos', count: alerts.filter((message) => message.unread).length },
    { id: 'release', label: 'Producción', count: overview?.approvals.filter((item) => item.stage === 'awaiting_client').length },
    { id: 'messages', label: 'Mensajes al cliente' },
  ]

  return (
    <div className="agents-layout">
      {overview && (
        <TicketDrawers
          tickets={overview.watch}
          portals={overview.portals}
          alerts={commentAlerts}
          onUpdate={(key, patch) => run(() => api.updateWatch(key, patch))}
          onHandOff={(key, repositoryId) => run(() => api.handOffTicket(key, repositoryId))}
        />
      )}
      <main className="agents-page">
        <header className="agents-page__header">
          <div>
            <a className="agents-page__back" href="/">← Tablero</a>
            <h1>Agentes</h1>
          </div>
          <div className="agents-page__status" aria-live="polite">
            {waiting > 0 && <span className="agents-page__alert">{waiting} te {waiting === 1 ? 'necesita' : 'necesitan'}</span>}
            {usage.input + usage.output + usage.cache > 0 && (
              <span className="agents-page__usage" title="Entrada, salida y caché de las tareas de los agentes">
                Consumo: {formatTokens(usage.input)} ent · {formatTokens(usage.output)} sal · {formatTokens(usage.cache)} caché · ${usage.cost.toFixed(2)}
              </span>
            )}
            {unreadTotal > 0 && <span className="agents-page__alert">{unreadTotal} mensajes sin leer</span>}
            {overview && (
              <Button variant="ghost" onClick={() => run(hasDemo ? api.clearDemo : api.loadDemo)}>
                {hasDemo ? 'Quitar datos de demostración' : 'Cargar datos de demostración'}
              </Button>
            )}
          </div>
        </header>

        {overview && <IngestBar status={overview.ingest} onToggle={(enabled) => run(() => api.setIngestEnabled(enabled))} onAutorun={(enabled) => run(() => api.setAutorun(enabled))} onRun={() => run(api.runIngest)} todero={overview.todero} onTodero={() => run(api.runTodero)} />}

        {overview && (
          <WorkBoard
            overview={overview}
            agentsById={agentsById}
            onApprove={(ids) => run(() => api.approveTasks(ids))}
            onAction={(id, action) => run(() => api.actOnTask(id, action))}
            onPortal={(id, repositoryId) => run(() => api.setTaskPortal(id, repositoryId))}
            onAddPortal={async (id, draft) => {
              const repository = await createRepository(draft)
              return run(() => api.setTaskPortal(id, repository.id))
            }}
            onPaste={(tickets) => run(() => api.addTicketByLink(tickets))}
            onSelectAgent={setSelectedId}
            leading={
              <RankedLane
                tickets={overview.watch}
                portals={overview.portals}
                alerts={commentAlerts}
                onUpdate={(key, patch) => run(() => api.updateWatch(key, patch))}
                onHandOff={(key, repositoryId) => run(() => api.handOffTicket(key, repositoryId))}
                onHandOffRanked={() => run(api.handOffRanked)}
              />
            }
          />
        )}

        {error && <p className="agents-page__error" role="alert">{error}</p>}
        {!overview && !error && <p className="agents-page__loading">Cargando agentes…</p>}

        {overview && (
          <>
            <div className="agents-page__stage">
              <AgentCrew agents={overview.agents} tasks={overview.tasks} selectedId={selected?.id} unreadByAgent={unreadByAgent} onSelect={setSelectedId} />
              <AgentOffice agents={overview.agents} tasks={overview.tasks} selectedId={selected?.id} onSelect={setSelectedId} />
              <AgentDetail
                agent={selected}
                task={task}
                messages={thread}
                agentsById={agentsById}
                onAction={(id, action) => run(() => api.actOnTask(id, action))}
                onSend={(body, taskId) => run(() => api.sendMessage(body, taskId))}
                onRead={() => run(api.markMessagesRead)}
                onTodero={() => void run(api.runTodero)}
              />
            </div>

            <section className="agents-page__tabs">
              <div role="tablist" aria-label="Secciones" className="agents-page__tablist">
                {tabs.map((item) => (
                  <button key={item.id} type="button" role="tab" id={`tab-${item.id}`} aria-selected={tab === item.id} aria-controls={`panel-${item.id}`} className={classNames('agents-page__tab', tab === item.id && 'agents-page__tab--active')} onClick={() => setTab(item.id)}>
                    {item.label}{item.count ? <span>{item.count}</span> : null}
                  </button>
                ))}
              </div>
              <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="agents-page__panel">
                {tab === 'estimates' && <EstimatorBoard estimates={overview.estimates} status={overview.estimator} onSync={() => run(api.syncEstimates)} onCompare={(key) => run(() => api.compareEstimate(key))} onPublish={(key) => run(() => api.publishComparison(key))} onBlock={(key, block, status) => run(() => api.setEstimateBlock(key, block, status))} onState={(key, state, note, reason, otherTicket) => run(() => api.setEstimateState(key, state, note, reason, otherTicket))} onEstimate={(key, repositoryId) => run(() => api.runEstimate(key, repositoryId))} portals={overview.portals} />}
                {tab === 'intake' && (
                  <TicketIntake
                    overview={overview}
                    onApply={(key, repositoryId, respond, text) => run(() => api.applyIntake(key, repositoryId, respond, text))}
                    onDismiss={(key) => run(() => api.dismissIntake(key))}
                    onSaveConfig={(config) => run(() => api.savePortalConfig(config))}
                    loadOptions={api.fetchConfigOptions}
                  />
                )}
                {tab === 'queue' && (
                  <AgentQueue
                    overview={overview}
                    onAdd={(input) => run(() => api.addTask(input))}
                    onAction={(id, action) => run(() => api.actOnTask(id, action))}
                    onHold={(id, held) => run(() => api.setPortalHold(id, held))}
                    onDeliver={(id, step) => run(() => (step === 'plan' ? api.planDelivery(id) : api.promoteDelivery(id)))}
                    onConfirmDelivery={(id, hash, message) => run(() => api.confirmDelivery(id, hash, message))}
                  />
                )}
                {tab === 'alerts' && (
                  <section className="agents-page__alerts" aria-label="Avisos">
                    {alerts.length === 0 && <p className="agents-page__loading">Sin avisos. Aquí llegan los tickets nuevos por aprobar y lo que los agentes necesitan contarte.</p>}
                    <ul>
                      {alerts.map((message) => (
                        <li key={message.id} className={classNames('agents-page__alert-item', message.unread && 'agents-page__alert-item--unread')}>{message.body}</li>
                      ))}
                    </ul>
                    {alerts.some((message) => message.unread) && <Button onClick={() => run(api.markMessagesRead)}>Marcar leídos</Button>}
                  </section>
                )}
                {tab === 'release' && (
                  <ReleaseBoard
                    overview={overview}
                    onAdd={(key, summary, repositoryId) => run(() => api.addApproval(key, summary, repositoryId))}
                    onStage={(key, stage) => run(() => api.setApprovalStage(key, stage))}
                    onRemove={(key) => run(() => api.removeApproval(key))}
                  />
                )}
                {tab === 'messages' && <MessageTemplates templates={overview.templates} onSave={(slug, title, body) => run(() => api.saveTemplate(slug, title, body))} />}
              </div>
            </section>
          </>
        )}
      </main>
    </div>
  )
}
