import { mkdtempSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { approveTasks, enqueueTask } from '../server/agent-queue.ts'
import { openDatabase } from '../server/db/client.ts'
import { agentMessages, agents, agentTasks, repositories, tickets } from '../server/db/schema.ts'
import { createIngestRunner, proposalNote } from '../server/ingest-runner.ts'
import { planQueue } from '../src/utils/agents.ts'
import type { AgentTask } from '../src/types/agents.ts'

const ROOT = mkdtempSync(join(process.env.TEST_TMP!, 'approval-'))

let passed = 0
const failures: string[] = []
const check = (name: string, ok: boolean, detail = '') => {
  if (ok) passed++
  else failures.push(`${name}${detail ? `: ${detail}` : ''}`)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? ` — ${detail}` : ''}`)
}

const now = new Date()
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString()
let issues: Array<{ key: string; fields: { summary: string; status: { name: string }; created: string; updated: string } }> = []
const jqls: string[] = []

const server = createServer((req, res) => {
  let body = ''
  req.on('data', (chunk) => (body += chunk))
  req.on('end', () => {
    if (req.url?.startsWith('/rest/api/3/search/jql')) {
      jqls.push((JSON.parse(body) as { jql: string }).jql)
      return void res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ issues }))
    }
    res.writeHead(404).end('{}')
  })
})
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = (server.address() as { port: number }).port

const db = openDatabase(join(ROOT, 'db.sqlite'))
const repo = db.insert(repositories).values({ name: 'portal', path: ROOT, baseBranch: 'staging', developmentBranch: 'develop', productionBranch: 'master', createdAt: now.toISOString() }).returning().get()
const card = (key: string, summary: string) =>
  db.insert(tickets).values({ key, summary, created: now.toISOString(), updated: now.toISOString(), addedAt: now.toISOString(), branches: {}, repositoryId: repo.id }).run()
card('PSE-3', 'Con card')
card('PSE-4', 'Con card y reabierto')

const runner = createIngestRunner(db, {
  intervalMinutes: 10,
  workingHours: { from: 0, to: 24, days: [0, 1, 2, 3, 4, 5, 6], timeZone: 'America/Bogota' },
  jiraEnv: { JIRA_BASE_URL: `http://127.0.0.1:${port}`, JIRA_EMAIL: 'test@test', JIRA_API_TOKEN: 'token' },
})

const tasks = () => db.select().from(agentTasks).all()
const byKey = (key: string) => tasks().filter((row) => row.ticketKey === key)
const issue = (key: string, status: string, created: string) => ({ key, fields: { summary: `Ticket ${key}`, status: { name: status }, created, updated: now.toISOString() } })

// 1. Primera revisión: solo Jira, todo queda por aprobar.
issues = [
  issue('PSE-1', 'Abierto', hoursAgo(2)),
  issue('ESNEVO-2', 'En curso', hoursAgo(400)),
  issue('PSE-3', 'En curso', hoursAgo(5)),
  issue('PSE-4', 'Reabierto', hoursAgo(300)),
  issue('EVO-5', 'Abierta', hoursAgo(900)),
]
await runner.runNow()
check('1 consulta solo lo asignado a ti', jqls[0]?.startsWith('assignee = currentUser() AND statusCategory != Done'), jqls[0])
check('1 primera ventana de 24 h', jqls[0]?.includes('created >= -1440m') && jqls[0]?.includes('CHANGED TO currentUser() AFTER -1440m'), jqls[0])
check('1 nuevo queda por aprobar', byKey('PSE-1')[0]?.status === 'proposed' && byKey('PSE-1')[0]?.phase === 'Nuevo en Jira · Abierto')
check('1 reasignado queda por aprobar', byKey('ESNEVO-2')[0]?.status === 'proposed' && byKey('ESNEVO-2')[0]?.phase === 'Reasignado a ti · En curso')
check('1 con card y sin reabrir no se propone', byKey('PSE-3').length === 0)
check('1 con card pero reabierto sí se propone', byKey('PSE-4')[0]?.status === 'proposed' && byKey('PSE-4')[0]?.phase === 'Reabierto en Jira')
check('1 abierto viejo dice que está asignado', byKey('EVO-5')[0]?.phase === 'Asignado a ti · Abierta')
check('1 nada queda en cola sin aprobación', tasks().every((row) => row.status === 'proposed'))
check('1 avisa qué llegó', db.select().from(agentMessages).all().some((row) => row.body.startsWith('Por aprobar desde Jira: PSE-1, ESNEVO-2, PSE-4, EVO-5')))

// 2. Segunda revisión: no duplica y usa el cursor.
await runner.runNow()
check('2 no duplica', tasks().length === 4, String(tasks().length))
check('2 ventana desde la última revisión', /created >= -1[5-6]m/.test(jqls[1] ?? ''), jqls[1])

// 3. El planificador ignora lo que está por aprobar.
db.insert(agents).values({ slug: 'arriero-test', name: 'Arriero', role: 'lead', definition: 'drupal-orchestrator', kind: 'lead', color: '#000', createdAt: now.toISOString() }).run()
const asTasks = () => tasks().map((row) => ({ ...row, repositoryId: row.repositoryId ?? repo.id, ticketKey: row.ticketKey ?? undefined, agentId: row.agentId ?? undefined })) as unknown as AgentTask[]
check('3 sin aprobar no se asigna a ningún agente', planQueue(asTasks(), db.select().from(agents).all(), new Set()).assignments.length === 0)

// 4. Aprobar varios, en el orden que se eligen.
const [one, two, three] = [byKey('EVO-5')[0].id, byKey('PSE-1')[0].id, byKey('PSE-4')[0].id]
const result = approveTasks(db, [one, two, one, 9999])
check('4 pasa a la cola los aprobados', byKey('EVO-5')[0].status === 'queued' && byKey('PSE-1')[0].status === 'queued')
check('4 respeta el orden elegido', byKey('EVO-5')[0].createdAt < byKey('PSE-1')[0].createdAt)
check('4 lo no aprobado sigue esperando', db.select().from(agentTasks).where(eq(agentTasks.id, three)).get()?.status === 'proposed')
check('4 ignora repetidos e inexistentes', result.approved.length === 2 && result.skipped.length === 1, JSON.stringify(result.skipped))
check('4 aprobar dos veces no hace nada', approveTasks(db, [one]).skipped[0]?.includes('no está por aprobar'))
check('4 el planificador ya toma el aprobado', planQueue(asTasks(), db.select().from(agents).all(), new Set()).assignments.length === 1)

// 5. Un ticket por aprobar no se duplica por otra vía.
const dup = enqueueTask(db, { source: 'manual', sourceRef: 'manual:PSE-4:1', kind: 'code', title: 'x', ticketKey: 'PSE-4', status: 'proposed' }, { ignoreHistory: true })
check('5 no duplica un ticket por aprobar', !dup.created && dup.reason.includes('por aprobar'), dup.created ? '' : dup.reason)

// 6. Lo descartado no vuelve en la siguiente revisión.
db.update(agentTasks).set({ status: 'cancelled' }).where(eq(agentTasks.id, byKey('ESNEVO-2')[0].id)).run()
await runner.runNow()
check('6 descartado no vuelve', byKey('ESNEVO-2').length === 1 && byKey('ESNEVO-2')[0].status === 'cancelled')

// 7. Notas.
check('7 nota de reabierto', proposalNote({ status: 'Reabierta', created: hoursAgo(1000) }, 60, now.getTime()) === 'Reabierto en Jira')
check('7 nota de nuevo', proposalNote({ status: 'Abierto', created: hoursAgo(0.5) }, 60, now.getTime()) === 'Nuevo en Jira · Abierto')

server.close()
console.log(`\n${passed} ok, ${failures.length} fallas`)
if (failures.length) {
  console.log(failures.join('\n'))
  process.exit(1)
}
process.exit(0)
