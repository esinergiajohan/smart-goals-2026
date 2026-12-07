import { eq } from 'drizzle-orm'
import type { AgentTaskKind } from '../src/types/agents.ts'
import type { Db } from './db/client.ts'
import { agents, agentTasks } from './db/schema.ts'

const XP_BY_KIND: Record<AgentTaskKind, number> = { code: 50, client_followup: 20, sla_config: 15 }
const COLLABORATOR_XP = 10

export const awardTaskXp = (db: Db, task: typeof agentTasks.$inferSelect) => {
  const owner = task.agentId ? db.select().from(agents).where(eq(agents.id, task.agentId)).get() : undefined
  if (owner) {
    db.update(agents).set({ xp: owner.xp + XP_BY_KIND[task.kind], tasksDone: owner.tasksDone + 1 }).where(eq(agents.id, owner.id)).run()
  }
  for (const slug of task.collaborators) {
    const helper = db.select().from(agents).where(eq(agents.slug, slug)).get()
    if (helper) db.update(agents).set({ xp: helper.xp + COLLABORATOR_XP }).where(eq(agents.id, helper.id)).run()
  }
}
