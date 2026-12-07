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
}

const OPEN_STATUSES = ['queued', 'running', 'waiting_user', 'handed_off'] as const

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
    if (open) return { created: false as const, reason: `${task.ticketKey} ya tiene una tarea abierta.` }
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
      status: 'queued',
      collaborators: [],
      createdAt: task.createdAt ?? new Date().toISOString(),
    })
    .returning()
    .get()
  return { created: true as const, id: row.id }
}

export const hasOpenTask = (db: Db, ticketKey: string) =>
  db.select().from(agentTasks).where(eq(agentTasks.ticketKey, ticketKey)).all().some((row) => row.status === 'queued' || row.status === 'running' || row.status === 'waiting_user')

