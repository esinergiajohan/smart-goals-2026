import { eq } from 'drizzle-orm'
import type { AgentTaskKind, AgentTaskSource } from '../src/types/agents.ts'
import type { Db } from './db/client.ts'
import { agentTasks, tickets } from './db/schema.ts'

export interface NewTask {
  source: AgentTaskSource
  sourceRef: string
  kind: AgentTaskKind
  title: string
  ticketKey?: string | null
  repositoryId?: number | null
  priority?: number
  createdAt?: string
  status?: 'proposed' | 'queued'
  phase?: string | null
}

const OPEN_STATUSES = ['proposed', 'queued', 'running', 'waiting_user', 'waiting_cloud', 'handed_off'] as const
const OPEN_LABEL: Record<(typeof OPEN_STATUSES)[number], string> = {
  proposed: 'por aprobar',
  queued: 'en cola',
  running: 'en curso',
  waiting_user: 'esperándote',
  waiting_cloud: 'en la nube',
  handed_off: 'la tomaste tú',
}

export const enqueueTask = (db: Db, task: NewTask, options: { ignoreHistory?: boolean } = {}) => {
  const repeated = db.select().from(agentTasks).where(eq(agentTasks.sourceRef, task.sourceRef)).all()
  if (!options.ignoreHistory && repeated.length) return { created: false as const, reason: 'Ya se había procesado.' }

  if (task.ticketKey) {
    const open = db
      .select()
      .from(agentTasks)
      .where(eq(agentTasks.ticketKey, task.ticketKey))
      .all()
      .find((row) => (OPEN_STATUSES as readonly string[]).includes(row.status))
    if (open) return { created: false as const, reason: `${task.ticketKey} ya tiene una tarea abierta (${OPEN_LABEL[open.status as keyof typeof OPEN_LABEL]}).` }
  }

  const repositoryId =
    task.repositoryId ??
    (task.ticketKey ? db.select().from(tickets).where(eq(tickets.key, task.ticketKey)).get()?.repositoryId : null) ??
    null

  const row = db
    .insert(agentTasks)
    .values({
      source: task.source,
      sourceRef: task.sourceRef,
      kind: task.kind,
      title: task.title.slice(0, 300),
      ticketKey: task.ticketKey ?? null,
      repositoryId,
      priority: task.priority ?? 0,
      status: task.status ?? 'queued',
      phase: task.phase ?? null,
      collaborators: [],
      createdAt: task.createdAt ?? new Date().toISOString(),
    })
    .returning()
    .get()
  return { created: true as const, id: row.id }
}

export const approveTasks = (db: Db, ids: number[]) => {
  const base = Date.now()
  const approved: Array<typeof agentTasks.$inferSelect> = []
  const skipped: string[] = []
  ;[...new Set(ids)].forEach((id, index) => {
    const row = db.select().from(agentTasks).where(eq(agentTasks.id, id)).get()
    if (!row) return void skipped.push(`#${id}: no existe`)
    if (row.status !== 'proposed') return void skipped.push(`${row.ticketKey ?? `#${id}`}: no está por aprobar`)
    const values = { status: 'queued' as const, phase: null, error: null, createdAt: new Date(base + index).toISOString() }
    db.update(agentTasks).set(values).where(eq(agentTasks.id, id)).run()
    approved.push({ ...row, ...values })
  })
  return { approved, skipped }
}

export const hasOpenTask = (db: Db, ticketKey: string) =>
  db.select().from(agentTasks).where(eq(agentTasks.ticketKey, ticketKey)).all().some((row) => ['proposed', 'queued', 'running', 'waiting_user', 'waiting_cloud'].includes(row.status))
