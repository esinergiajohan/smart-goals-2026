import type { Delivery } from './delivery.ts'

export type AgentKind = 'lead' | 'specialist' | 'ops'
export type AgentStatus = 'idle' | 'working' | 'waiting_user'
export type AgentTaskSource = 'jira' | 'slack' | 'manual' | 'demo'
export type AgentTaskKind = 'code' | 'client_followup' | 'sla_config'
export type AgentTaskStatus = 'proposed' | 'queued' | 'running' | 'waiting_user' | 'waiting_cloud' | 'handed_off' | 'done' | 'failed' | 'cancelled'
export type AgentMessageRole = 'agent' | 'user' | 'system'
export type AgentMessageKind = 'text' | 'handoff' | 'approval'
export type TemplateStage =
  | 'first_response'
  | 'completed'
  | 'prod_approval'
  | 'internal_final'
  | 'internal_blocked_deploy'
  | 'internal_blocked_customer'
export type WatchState = 'working' | 'awaiting_approval' | 'approved' | 'blocked_deploy' | 'blocked_customer' | 'unclear'

export type AuditState = 'awaiting_prod' | 'done_prod' | 'not_applicable' | 'blocked'
export type IntakeStage = 'pending' | 'done' | 'dismissed'
export type ApprovalStage = 'awaiting_client' | 'approved_for_prod' | 'blocked'

export interface Agent {
  id: number
  slug: string
  name: string
  role: string
  definition: string
  kind: AgentKind
  color: string
  xp: number
  level: number
  levelProgress: number
  tasksDone: number
  status: AgentStatus
  currentTaskId?: number
  helpingTaskId?: number
  activity?: string
}

export type QueueBlock =
  | { reason: 'portal_busy'; byAgent: string; byTicket?: string }
  | { reason: 'portal_held' }
  | { reason: 'no_free_agent' }
  | { reason: 'needs_portal' }

export interface AgentTask {
  id: number
  source: AgentTaskSource
  sourceRef?: string
  kind: AgentTaskKind
  ticketKey?: string
  title: string
  repositoryId?: number
  portal?: string
  priority: number
  status: AgentTaskStatus
  agentId?: number
  collaborators: string[]
  phase?: string
  summary?: string
  error?: string
  branch?: string
  inputTokens: number
  outputTokens: number
  cacheTokens: number
  costUsd: number
  createdAt: string
  startedAt?: string
  finishedAt?: string
  position?: number
  blockedBy?: QueueBlock
}

export interface AgentMessage {
  id: number
  taskId?: number
  agentId?: number
  role: AgentMessageRole
  kind: AgentMessageKind
  body: string
  unread: boolean
  createdAt: string
}

export interface MessageTemplate {
  slug: string
  stage: TemplateStage
  title: string
  body: string
}

export interface ReleaseApproval {
  ticketKey: string
  summary: string
  repositoryId?: number
  portal?: string
  stage: ApprovalStage
  stagingAt: string
  approvedAt?: string
  note?: string
}

export interface PortalHold {
  repositoryId: number
  portal: string
  note?: string
  since: string
}

export interface IntakeItem {
  ticketKey: string
  summary: string
  source: AgentTaskSource
  repositoryId?: number
  portal?: string
  stage: IntakeStage
  responseUrl?: string
  report?: string
  error?: string
  createdAt: string
}

export interface PortalTicketConfig {
  repositoryId: number
  portal: string
  application: string
  customerAccount: string
  tempoAccountId: number
  tempoAccountName: string
  estimate: string
}

export interface TicketConfigOptions {
  applications: string[]
  customerAccounts: string[]
  tempoAccounts: Array<{ id: number; name: string }>
}

export interface WatchedTicket {
  ticketKey: string
  summary: string
  status: string
  projectKey: string
  issueTypeId?: string
  parentIssueTypeId?: string
  state: WatchState
  reason: string
  blockers: string[]
  needsYou: boolean
  source: string
  slaText?: string
  slaBreached: boolean
  slaRemainingMs?: number
  auditState?: AuditState
  auditDate?: string
  jiraUpdated: string
  classifiedAt: string
  application?: string
  rank?: number
  dismissed: boolean
  suggestedRepositoryId?: number
  openTask?: { status: AgentTaskStatus; agent?: string }
}

export interface ToderoStatus {
  running: boolean
  lastRunAt?: string
  lastError?: string
  lastCostUsd?: number
  lastCount?: number
  progress?: string
}

export interface IngestStatus {
  enabled: boolean
  autorun: boolean
  running: boolean
  intervalMinutes: number
  workingHours: string
  withinWorkingHours: boolean
  lastRunAt?: string
  lastError?: string
  lastJiraCount?: number
}

export interface EstimateBlock {
  block: string
  hours: number
}

export type BlockStatus = 'pending' | 'in_progress' | 'done'
export type EstimateState = 'active' | 'paused' | 'blocked'
export type StateReason = 'persona' | 'accesos' | 'ticket' | 'otro'

export interface StateInterval {
  state: EstimateState
  reason?: StateReason
  note?: string
  otherTicket?: string
  startedAt: string
  endedAt?: string
  seconds: number
}

export interface ReasonTotal {
  state: Exclude<EstimateState, 'active'>
  reason: StateReason
  seconds: number
  count: number
}

export interface EstimateTimeline {
  activeSeconds: number
  pausedSeconds: number
  blockedSeconds: number
  byReason: ReasonTotal[]
  history: StateInterval[]
}

export interface BlockProgress {
  status: BlockStatus
  startedAt?: string
  doneAt?: string
}

export interface EstimateBlocker {
  what: string
  dependsOn: string
}

export interface ComparisonBlock {
  block: string
  estimated: number
  actual: number
  clock?: number
  note: string
}

export interface EstimateComparison {
  blocks: ComparisonBlock[]
  totalEstimated: number
  totalActual: number
  worklogs: number
  partial: boolean
  summary: string
  causes: string[]
  lessons: string[]
  totalClock?: number
  pausedHours?: number
  blockedHours?: number
  commentUrl?: string
}

export interface TicketEstimate {
  ticketKey: string
  summary: string
  hours: number
  low: number
  high: number
  includesBackend: boolean
  breakdown: EstimateBlock[]
  blockers: EstimateBlocker[]
  assumptions: string[]
  commentUrl?: string
  source: string
  estimatedAt: string
  status?: string
  done: boolean
  actualHours?: number
  actualSyncedAt?: string
  deviationPct?: number
  comparison?: EstimateComparison
  comparedAt?: string
  comparing: boolean
  compareError?: string
  blockStatus: Record<string, BlockProgress>
  state: EstimateState
  stateNote?: string
  stateSince?: string
  stateReason?: StateReason
  timeline: EstimateTimeline
  blockClock: Record<string, number>
}

export interface EstimatorStatus {
  running: boolean
  estimating: Array<{ ticketKey: string; startedAt: string; portal?: string }>
  estimateErrors: Array<{ ticketKey: string; error: string }>
  lastSyncAt?: string
  lastError?: string
}

export interface AgentsOverview {
  ingest: IngestStatus
  watch: WatchedTicket[]
  todero: ToderoStatus
  estimates: TicketEstimate[]
  estimator: EstimatorStatus
  intake: IntakeItem[]
  portalConfigs: PortalTicketConfig[]
  agents: Agent[]
  tasks: AgentTask[]
  messages: AgentMessage[]
  templates: MessageTemplate[]
  approvals: ReleaseApproval[]
  holds: PortalHold[]
  deliveries: Delivery[]
  portals: Array<{ id: number; name: string }>
}
