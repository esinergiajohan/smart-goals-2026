import type { TaskLeftovers } from '../leftovers.ts'
import { index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'
import type { ReviewResult, ReviewRole, ReviewStatus } from '../../src/types/review.ts'
import type { TicketBranches } from '../../src/types/jira.ts'
import type {
  AgentKind,
  AgentMessageKind,
  AgentMessageRole,
  AgentTaskKind,
  AgentTaskSource,
  AgentTaskStatus,
  ApprovalStage,
  AuditState,
  EstimateBlock,
  BlockProgress,
  EstimateBlocker,
  EstimateComparison,
  EstimateState,
  IntakeStage,
  StateReason,
  TemplateStage,
  WatchState,
} from '../../src/types/agents.ts'
import type { PlanContent, PlanStatus } from '../../src/types/plan.ts'
import type { PullRequestState } from '../../src/types/pullRequest.ts'

export const repositories = sqliteTable('repositories', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  path: text('path').notNull().unique(),
  baseBranch: text('base_branch').notNull(),
  developmentBranch: text('development_branch').notNull(),
  productionBranch: text('production_branch').notNull(),
  createdAt: text('created_at').notNull(),
})

export const tickets = sqliteTable('tickets', {
  key: text('key').primaryKey(),
  summary: text('summary').notNull(),
  created: text('created').notNull(),
  updated: text('updated').notNull(),
  addedAt: text('added_at').notNull(),
  deployedAt: text('deployed_at'),
  featuredCommentId: text('featured_comment_id'),
  closureCommentUrl: text('closure_comment_url'),
  branches: text('branches', { mode: 'json' }).$type<Partial<TicketBranches>>(),
  repositoryId: integer('repository_id').references(() => repositories.id, { onDelete: 'set null' }),
})

export const reviews = sqliteTable('reviews', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  ticketKey: text('ticket_key').notNull(),
  repositoryId: integer('repository_id')
    .notNull()
    .references(() => repositories.id),
  role: text('role').$type<ReviewRole>().notNull(),
  branch: text('branch').notNull(),
  base: text('base').notNull(),
  status: text('status').$type<ReviewStatus>().notNull(),
  mode: text('mode').$type<'review' | 'recheck'>(),
  iteration: integer('iteration'),
  previousReviewId: integer('previous_review_id'),
  outputDir: text('output_dir'),
  commitSha: text('commit_sha'),
  decision: text('decision'),
  verdict: text('verdict'),
  summary: text('summary'),
  result: text('result', { mode: 'json' }).$type<ReviewResult>(),
  developerComment: text('developer_comment'),
  certified: integer('certified', { mode: 'boolean' }),
  certificationError: text('certification_error'),
  error: text('error'),
  costUsd: real('cost_usd'),
  createdAt: text('created_at').notNull(),
  startedAt: text('started_at'),
  finishedAt: text('finished_at'),
})

export const pullRequests = sqliteTable(
  'pull_requests',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    repositoryId: integer('repository_id')
      .notNull()
      .references(() => repositories.id),
    externalId: integer('external_id').notNull(),
    ticketKey: text('ticket_key'),
    title: text('title').notNull(),
    sourceBranch: text('source_branch').notNull(),
    destinationBranch: text('destination_branch').notNull(),
    state: text('state').$type<PullRequestState>().notNull(),
    url: text('url').notNull(),
    authorId: text('author_id').notNull(),
    createdAt: text('created_at').notNull(),
    closedAt: text('closed_at'),
    approvedBy: text('approved_by', { mode: 'json' }).$type<string[]>().notNull(),
    changesRequested: integer('changes_requested').notNull(),
    pushesAfterOpen: integer('pushes_after_open').notNull(),
    reviewerComments: integer('reviewer_comments').notNull().default(0),
    mergedBy: text('merged_by'),
    selfClosed: integer('self_closed', { mode: 'boolean' }).notNull().default(false),
    reviewerCommits: integer('reviewer_commits').notNull().default(0),
    syncedAt: text('synced_at').notNull(),
  },
  (table) => [uniqueIndex('pull_requests_repository_external').on(table.repositoryId, table.externalId)],
)

export const plans = sqliteTable('plans', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  ticketKey: text('ticket_key').notNull(),
  repositoryId: integer('repository_id').references(() => repositories.id),
  status: text('status').$type<PlanStatus>().notNull(),
  content: text('content', { mode: 'json' }).$type<PlanContent>(),
  outputDir: text('output_dir'),
  error: text('error'),
  costUsd: real('cost_usd'),
  jiraCommentId: text('jira_comment_id'),
  jiraCommentUrl: text('jira_comment_url'),
  createdAt: text('created_at').notNull(),
  startedAt: text('started_at'),
  finishedAt: text('finished_at'),
})

export const agents = sqliteTable('agents', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  role: text('role').notNull(),
  definition: text('definition').notNull(),
  kind: text('kind').$type<AgentKind>().notNull(),
  color: text('color').notNull(),
  xp: integer('xp').notNull().default(0),
  tasksDone: integer('tasks_done').notNull().default(0),
  createdAt: text('created_at').notNull(),
})

export const agentTasks = sqliteTable('agent_tasks', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  source: text('source').$type<AgentTaskSource>().notNull(),
  sourceRef: text('source_ref'),
  kind: text('kind').$type<AgentTaskKind>().notNull(),
  ticketKey: text('ticket_key'),
  title: text('title').notNull(),
  repositoryId: integer('repository_id').references(() => repositories.id, { onDelete: 'set null' }),
  priority: integer('priority').notNull().default(0),
  status: text('status').$type<AgentTaskStatus>().notNull(),
  agentId: integer('agent_id').references(() => agents.id, { onDelete: 'set null' }),
  collaborators: text('collaborators', { mode: 'json' }).$type<string[]>().notNull(),
  phase: text('phase'),
  summary: text('summary'),
  error: text('error'),
  sessionId: text('session_id'),
  branch: text('branch'),
  outputDir: text('output_dir'),
  leftovers: text('leftovers', { mode: 'json' }).$type<TaskLeftovers>(),
  inputTokens: integer('input_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  cacheTokens: integer('cache_tokens').notNull().default(0),
  costUsd: real('cost_usd').notNull().default(0),
  createdAt: text('created_at').notNull(),
  startedAt: text('started_at'),
  finishedAt: text('finished_at'),
})

export const agentMessages = sqliteTable('agent_messages', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  taskId: integer('task_id').references(() => agentTasks.id, { onDelete: 'cascade' }),
  agentId: integer('agent_id').references(() => agents.id, { onDelete: 'set null' }),
  role: text('role').$type<AgentMessageRole>().notNull(),
  kind: text('kind').$type<AgentMessageKind>().notNull(),
  body: text('body').notNull(),
  readAt: text('read_at'),
  createdAt: text('created_at').notNull(),
})

export const messageTemplates = sqliteTable('message_templates', {
  slug: text('slug').primaryKey(),
  stage: text('stage').$type<TemplateStage>().notNull(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  updatedAt: text('updated_at').notNull(),
})

export const releaseApprovals = sqliteTable('release_approvals', {
  ticketKey: text('ticket_key').primaryKey(),
  summary: text('summary').notNull(),
  repositoryId: integer('repository_id').references(() => repositories.id, { onDelete: 'set null' }),
  stage: text('stage').$type<ApprovalStage>().notNull(),
  auto: integer('auto', { mode: 'boolean' }).notNull().default(false),
  stagingAt: text('staging_at').notNull(),
  approvedAt: text('approved_at'),
  note: text('note'),
})

export const portalHolds = sqliteTable('portal_holds', {
  repositoryId: integer('repository_id')
    .primaryKey()
    .references(() => repositories.id, { onDelete: 'cascade' }),
  note: text('note'),
  since: text('since').notNull(),
})

export const ingestState = sqliteTable('ingest_state', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
})

export const portalTicketConfig = sqliteTable('portal_ticket_config', {
  repositoryId: integer('repository_id')
    .primaryKey()
    .references(() => repositories.id, { onDelete: 'cascade' }),
  application: text('application').notNull(),
  customerAccount: text('customer_account').notNull(),
  tempoAccountId: integer('tempo_account_id').notNull(),
  tempoAccountName: text('tempo_account_name').notNull(),
  estimate: text('estimate').notNull().default('2h'),
})

export const ticketIntake = sqliteTable('ticket_intake', {
  ticketKey: text('ticket_key').primaryKey(),
  summary: text('summary').notNull(),
  source: text('source').$type<AgentTaskSource>().notNull(),
  repositoryId: integer('repository_id').references(() => repositories.id, { onDelete: 'set null' }),
  stage: text('stage').$type<IntakeStage>().notNull(),
  responseUrl: text('response_url'),
  report: text('report'),
  error: text('error'),
  createdAt: text('created_at').notNull(),
  doneAt: text('done_at'),
})

export const ticketWatch = sqliteTable('ticket_watch', {
  ticketKey: text('ticket_key').primaryKey(),
  summary: text('summary').notNull(),
  status: text('status').notNull(),
  projectKey: text('project_key').notNull(),
  issueTypeId: text('issue_type_id'),
  parentIssueTypeId: text('parent_issue_type_id'),
  state: text('state').$type<WatchState>().notNull(),
  reason: text('reason').notNull(),
  blockers: text('blockers', { mode: 'json' }).$type<string[]>().notNull(),
  needsYou: integer('needs_you', { mode: 'boolean' }).notNull().default(false),
  source: text('source').notNull(),
  slaText: text('sla_text'),
  slaBreached: integer('sla_breached', { mode: 'boolean' }).notNull().default(false),
  slaRemainingMs: integer('sla_remaining_ms'),
  auditState: text('audit_state').$type<AuditState>(),
  auditDate: text('audit_date'),
  application: text('application'),
  jiraUpdated: text('jira_updated').notNull(),
  classifiedAt: text('classified_at').notNull(),
})

export const ticketWatchPrefs = sqliteTable('ticket_watch_prefs', {
  ticketKey: text('ticket_key').primaryKey(),
  rank: integer('rank'),
  dismissedAtUpdated: text('dismissed_at_updated'),
})

export const ticketEstimates = sqliteTable('ticket_estimates', {
  ticketKey: text('ticket_key').primaryKey(),
  summary: text('summary').notNull(),
  hours: real('hours').notNull(),
  low: real('low').notNull(),
  high: real('high').notNull(),
  includesBackend: integer('includes_backend', { mode: 'boolean' }).notNull().default(false),
  breakdown: text('breakdown', { mode: 'json' }).$type<EstimateBlock[]>().notNull(),
  blockers: text('blockers', { mode: 'json' }).$type<EstimateBlocker[]>().notNull(),
  assumptions: text('assumptions', { mode: 'json' }).$type<string[]>().notNull(),
  commentUrl: text('comment_url'),
  source: text('source').notNull(),
  estimatedAt: text('estimated_at').notNull(),
  status: text('status'),
  done: integer('done', { mode: 'boolean' }).notNull().default(false),
  actualSeconds: integer('actual_seconds'),
  actualSyncedAt: text('actual_synced_at'),
  comparison: text('comparison', { mode: 'json' }).$type<EstimateComparison>(),
  comparedAt: text('compared_at'),
  blockStatus: text('block_status', { mode: 'json' }).$type<Record<string, BlockProgress>>(),
  state: text('state').$type<EstimateState>().notNull().default('active'),
  stateNote: text('state_note'),
  stateSince: text('state_since'),
})

export const ticketEstimateStates = sqliteTable(
  'ticket_estimate_states',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    ticketKey: text('ticket_key')
      .notNull()
      .references(() => ticketEstimates.ticketKey, { onDelete: 'cascade' }),
    state: text('state').$type<EstimateState>().notNull(),
    reason: text('reason').$type<StateReason>(),
    note: text('note'),
    otherTicket: text('other_ticket'),
    startedAt: text('started_at').notNull(),
    endedAt: text('ended_at'),
  },
  (table) => [index('ticket_estimate_states_ticket_idx').on(table.ticketKey, table.startedAt)],
)
