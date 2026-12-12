import { eq } from 'drizzle-orm'
import type { IngestStatus } from '../src/types/agents.ts'
import { enqueueTask } from './agent-queue.ts'
import type { Db } from './db/client.ts'
import { agentMessages, ingestState, tickets } from './db/schema.ts'
import { fetchNewAssignedIssues, type JiraEnv } from './jira-api.ts'
import { isWithinWorkingHours } from './working-hours.ts'

export interface IngestConfig {
  intervalMinutes: number
  workingHours: { from: number; to: number; days: number[]; timeZone: string }
  jiraEnv: JiraEnv
}

const FIRST_WINDOW_MINUTES = 24 * 60
const CURSOR_OVERLAP_MINUTES = 15
const OPEN_STATUS = /^(abiert|reabiert|open|reopened)/i
const REOPENED_STATUS = /^(reabiert|reopened)/i

export const proposalNote = (issue: { status: string; created: string }, windowMinutes: number, now = Date.now()) => {
  if (REOPENED_STATUS.test(issue.status)) return `Reabierto en Jira`
  if (now - Date.parse(issue.created) <= windowMinutes * 60_000) return `Nuevo en Jira · ${issue.status}`
  if (OPEN_STATUS.test(issue.status)) return `Asignado a ti · ${issue.status}`
  return `Reasignado a ti · ${issue.status}`
}

export const createIngestRunner = (db: Db, config: IngestConfig, onChange: () => void = () => undefined) => {
  let running = false
  let timer: NodeJS.Timeout | undefined

  const getState = (key: string) => db.select().from(ingestState).where(eq(ingestState.key, key)).get()?.value
  const setState = (key: string, value: string) =>
    db.insert(ingestState).values({ key, value }).onConflictDoUpdate({ target: ingestState.key, set: { value } }).run()
  const clearState = (key: string) => db.delete(ingestState).where(eq(ingestState.key, key)).run()

  const withinWorkingHours = (date = new Date()) => isWithinWorkingHours(config.workingHours, date)

  const status = (): IngestStatus => ({
    enabled: getState('enabled') === '1',
    autorun: false,
    running,
    intervalMinutes: config.intervalMinutes,
    workingHours: `${config.workingHours.from}:00–${config.workingHours.to}:00, lun–vie`,
    withinWorkingHours: withinWorkingHours(),
    ...(getState('lastRunAt') && { lastRunAt: getState('lastRunAt') }),
    ...(getState('lastError') && { lastError: getState('lastError') }),
    ...(getState('lastJiraCount') && { lastJiraCount: Number(getState('lastJiraCount')) }),
  })

  const notify = (body: string) =>
    db.insert(agentMessages).values({ role: 'agent', kind: 'handoff', body, createdAt: new Date().toISOString() }).run()

  const pollJira = async (startedAt: Date) => {
    const cursor = getState('jiraCursor')
    const windowMinutes = cursor ? (startedAt.getTime() - Date.parse(cursor)) / 60_000 + CURSOR_OVERLAP_MINUTES : FIRST_WINDOW_MINUTES
    const issues = await fetchNewAssignedIssues(config.jiraEnv, windowMinutes)
    const withCard = new Set(db.select().from(tickets).all().map((row) => row.key.toUpperCase()))
    const proposed: string[] = []
    for (const issue of issues) {
      const key = issue.key.toUpperCase()
      const reopened = REOPENED_STATUS.test(issue.status)
      if (withCard.has(key) && !reopened) continue
      const result = enqueueTask(db, {
        source: 'jira',
        sourceRef: reopened ? `jira:${key}:reabierto:${issue.updated.slice(0, 10)}` : `jira:${key}`,
        kind: 'code',
        title: issue.summary,
        ticketKey: key,
        status: 'proposed',
        phase: proposalNote(issue, windowMinutes, startedAt.getTime()),
      })
      if (result.created) proposed.push(key)
    }
    setState('jiraCursor', startedAt.toISOString())
    if (proposed.length) {
      notify(`Por aprobar desde Jira: ${proposed.join(', ')}. Están en la pestaña Cola; pasa a ejecución los que quieras.`)
    }
    return proposed.length
  }

  const runOnce = async (options: { force?: boolean } = {}) => {
    if (running) return
    if (!options.force && (getState('enabled') !== '1' || !withinWorkingHours())) return
    running = true
    const startedAt = new Date()
    try {
      setState('lastJiraCount', String(await pollJira(startedAt)))
      clearState('lastError')
    } catch (error) {
      setState('lastError', `Jira: ${error instanceof Error ? error.message : 'falló'}`)
    } finally {
      setState('lastRunAt', startedAt.toISOString())
      running = false
      onChange()
    }
  }

  return {
    status,
    setEnabled: (enabled: boolean) => setState('enabled', enabled ? '1' : '0'),
    runNow: () => runOnce({ force: true }),
    start() {
      timer = setInterval(() => void runOnce(), config.intervalMinutes * 60_000)
      timer.unref()
    },
  }
}

export type IngestRunner = ReturnType<typeof createIngestRunner>
