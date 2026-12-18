import type { AgentsOverview, BlockStatus, EstimateState, AgentTaskKind, ApprovalStage, PortalTicketConfig, TicketConfigOptions, StateReason } from '../types/agents.ts'
import { apiRequest } from './api.ts'

const ROUTE = '/api/agents'

const send = (path: string, method: string, body: unknown = {}, signal?: AbortSignal) =>
  apiRequest<AgentsOverview>(`${ROUTE}${path}`, { method, body: JSON.stringify(body), signal })

export const fetchAgents = (signal?: AbortSignal) => apiRequest<AgentsOverview>(ROUTE, { signal })

export const addTask = (task: { title: string; ticketKey?: string; repositoryId?: number; priority?: number; kind?: AgentTaskKind }) =>
  send('/tasks', 'POST', task)

export const actOnTask = (id: number, action: 'cancel' | 'take' | 'complete' | 'resume' | 'unapprove' | 'refresh') =>
  send(`/tasks/${id}`, 'PATCH', { action })

export const planDelivery = (id: number) => send(`/tasks/${id}/delivery/plan`, 'POST')

export const confirmDelivery = (id: number, hash: string, message: string) => send(`/tasks/${id}/delivery/confirm`, 'POST', { hash, message })

export const promoteDelivery = (id: number) => send(`/tasks/${id}/delivery/promote`, 'POST')

export const sendMessage = (body: string, taskId?: number) => send('/messages', 'POST', { body, taskId })

export const markMessagesRead = () => send('/messages/read', 'POST')

export const saveTemplate = (slug: string, title: string, body: string) => send(`/templates/${slug}`, 'PUT', { title, body })

export const addApproval = (ticketKey: string, summary: string, repositoryId?: number) =>
  send('/approvals', 'POST', { ticketKey, summary, repositoryId })

export const setApprovalStage = (ticketKey: string, stage: ApprovalStage) => send(`/approvals/${ticketKey}`, 'PATCH', { stage })

export const removeApproval = (ticketKey: string) => send(`/approvals/${ticketKey}`, 'DELETE', {})

export const setPortalHold = (repositoryId: number, held: boolean) =>
  send(`/holds/${repositoryId}`, held ? 'PUT' : 'DELETE', {})

export const runIngest = () => send('/ingest/run', 'POST')

export const setIngestEnabled = (enabled: boolean) => send('/ingest/enabled', 'PUT', { enabled })

export const updateWatch = (ticketKey: string, patch: { dismiss?: boolean; restore?: boolean; rank?: number | null }) =>
  send(`/watch/${ticketKey}`, 'PATCH', patch)

export const handOffTicket = (ticketKey: string, repositoryId?: number) => send(`/watch/${ticketKey}/handoff`, 'POST', { repositoryId })

export const handOffRanked = () => send('/watch/handoff-ranked', 'POST')

export const runTodero = () => send('/todero/run', 'POST')

export const setAutorun = (enabled: boolean) => send('/runner/enabled', 'PUT', { enabled })

export const addTicketByLink = (ticket: string, repositoryId?: number, urgent?: boolean) =>
  send('/ingest/ticket', 'POST', { ticket, repositoryId, urgent })

export const approveTasks = (ids: number[]) => send('/tasks/approve', 'POST', { ids })

export const setTaskPortal = (id: number, repositoryId: number) => send(`/tasks/${id}`, 'PATCH', { action: 'set_portal', repositoryId })

export const loadDemo = () => send('/demo', 'POST')

export const clearDemo = () => send('/demo', 'DELETE', {})

export const fetchConfigOptions = () => apiRequest<TicketConfigOptions>(`${ROUTE}/ticket-config/options`)

export const savePortalConfig = (config: Omit<PortalTicketConfig, 'portal'>) =>
  send(`/ticket-config/${config.repositoryId}`, 'PUT', config)

export const applyIntake = (ticketKey: string, repositoryId: number | undefined, respond: boolean, responseText?: string) =>
  send(`/intake/${ticketKey}/apply`, 'POST', { repositoryId, respond, responseText })

export const dismissIntake = (ticketKey: string) => send(`/intake/${ticketKey}/dismiss`, 'POST')

export const syncEstimates = () => send('/estimates/sync', 'POST')

export const compareEstimate = (ticketKey: string) => send(`/estimates/${ticketKey}/compare`, 'POST')

export const publishComparison = (ticketKey: string) => send(`/estimates/${ticketKey}/publish-comparison`, 'POST')

export const runEstimate = (ticketKey: string, repositoryId: number) => send('/estimates/run', 'POST', { ticketKey, repositoryId })

export const setEstimateBlock = (ticketKey: string, block: string, status: BlockStatus) => send(`/estimates/${ticketKey}/blocks`, 'PATCH', { block, status })

export const setEstimateState = (ticketKey: string, state: EstimateState, note?: string, reason?: StateReason, otherTicket?: string) =>
  send(`/estimates/${ticketKey}/state`, 'PATCH', { state, note, reason, otherTicket })
