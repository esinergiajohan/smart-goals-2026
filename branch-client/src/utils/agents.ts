import type { Agent, AgentTask, QueueBlock } from '../types/agents.ts'

const XP_PER_LEVEL_STEP = 50

export const levelFromXp = (xp: number) => {
  const level = Math.floor(Math.sqrt(xp / XP_PER_LEVEL_STEP)) + 1
  const floor = XP_PER_LEVEL_STEP * (level - 1) ** 2
  const ceiling = XP_PER_LEVEL_STEP * level ** 2
  return { level, progress: (xp - floor) / (ceiling - floor) }
}

export const ACTIVE_STATUSES = ['running', 'waiting_user'] as const

export const isActiveTask = (task: Pick<AgentTask, 'status'>) =>
  task.status === 'running' || task.status === 'waiting_user'

export const portalKey = (task: Pick<AgentTask, 'repositoryId' | 'ticketKey' | 'id'>) =>
  task.repositoryId ? `portal:${task.repositoryId}` : `task:${task.ticketKey ?? task.id}`

const byTurn = (a: AgentTask, b: AgentTask) => b.priority - a.priority || a.createdAt.localeCompare(b.createdAt)

export interface QueuePlan {
  assignments: Array<{ taskId: number; agentId: number }>
  blocked: Map<number, QueueBlock>
  positions: Map<number, number>
}

export const planQueue = (
  tasks: AgentTask[],
  agents: Pick<Agent, 'id' | 'name' | 'kind'>[],
  heldPortals: Set<number>,
): QueuePlan => {
  const leads = agents.filter((agent) => agent.kind === 'lead')
  const owners = new Map(agents.map((agent) => [agent.id, agent.name]))
  const busyAgents = new Set<number>()
  const portalOwner = new Map<string, { byAgent: string; byTicket?: string }>()

  for (const task of tasks.filter(isActiveTask)) {
    if (task.agentId) busyAgents.add(task.agentId)
    portalOwner.set(portalKey(task), {
      byAgent: (task.agentId && owners.get(task.agentId)) || 'un agente',
      byTicket: task.ticketKey,
    })
  }

  const freeLeads = leads.filter((lead) => !busyAgents.has(lead.id))
  const plan: QueuePlan = { assignments: [], blocked: new Map(), positions: new Map() }
  const queue = tasks.filter((task) => task.status === 'queued').sort(byTurn)

  queue.forEach((task, index) => {
    plan.positions.set(task.id, index + 1)
    if (!task.repositoryId) return void plan.blocked.set(task.id, { reason: 'needs_portal' })
    const key = portalKey(task)
    const owner = portalOwner.get(key)

    if (owner) return void plan.blocked.set(task.id, { reason: 'portal_busy', ...owner })
    if (task.repositoryId && heldPortals.has(task.repositoryId)) return void plan.blocked.set(task.id, { reason: 'portal_held' })

    const lead = freeLeads.shift()
    if (!lead) return void plan.blocked.set(task.id, { reason: 'no_free_agent' })

    plan.assignments.push({ taskId: task.id, agentId: lead.id })
    portalOwner.set(key, { byAgent: lead.name, byTicket: task.ticketKey })
  })

  return plan
}

export const formatElapsed = (from: string, to = Date.now()) => {
  const seconds = Math.max(0, Math.floor((to - Date.parse(from)) / 1000))
  const minutes = Math.floor(seconds / 60)
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`
}

export const greeting = (date = new Date()) => {
  const hour = date.getHours()
  return hour < 12 ? 'Buenos días' : hour < 19 ? 'Buenas tardes' : 'Buenas noches'
}

export const TEMPLATE_VARIABLE = /\{\{\s*([a-z_]+)\s*\}\}/g

export const templateVariables = (body: string) => [
  ...new Set([...body.matchAll(TEMPLATE_VARIABLE)].map((match) => match[1])),
]

export const fillTemplate = (body: string, values: Record<string, string>) =>
  body.replace(TEMPLATE_VARIABLE, (whole, name: string) => values[name]?.trim() || whole)

export const formatTokens = (value: number) =>
  value >= 1_000_000 ? `${(value / 1_000_000).toFixed(1)} M` : value >= 1_000 ? `${Math.round(value / 1_000)} k` : String(value)
