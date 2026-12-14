import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { createAgentRunner } from '../server/agent-runner.ts'
import { cloudChanges, type CloudSnapshot, failedChecks, stuckReason, viewCloud } from '../server/cloud-watch.ts'
import { openDatabase } from '../server/db/client.ts'
import { agentMessages, agents, agentTasks, ingestState, repositories } from '../server/db/schema.ts'

const ROOT = mkdtempSync(join(process.env.TEST_TMP!, 'cloud-'))
const FAKE = join(import.meta.dirname, 'fake-claude.mjs')
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

let passed = 0
const failures: string[] = []
const check = (name: string, ok: boolean, detail = '') => {
  if (ok) passed++
  else failures.push(`${name}${detail ? `: ${detail}` : ''}`)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? ` — ${detail}` : ''}`)
}

const issue = (number: number, labels: string[], state: 'OPEN' | 'CLOSED' = 'OPEN', lastComment?: string) => ({ number, title: `PSE-1 ticket ${number}`, state, labels, ...(lastComment && { lastComment }) })
const pull = (number: number, base: string, state: 'OPEN' | 'MERGED' | 'CLOSED', extra: Partial<CloudSnapshot['pulls'][number]> = {}) => ({
  number,
  head: `feature/PSE-1-x-${number}`,
  base,
  state,
  draft: false,
  conflict: false,
  ci: 'ok' as const,
  ...extra,
})

// 1. Vista de la nube (sin IA).
{
  const working = viewCloud({ issues: [issue(10, ['ia-trabajando'])], pulls: [] })
  check('1 trabajando no es «en develop»', !working.landed && working.phase === '#10 ia-dev trabajando', working.phase)
  const withPr = viewCloud({ issues: [issue(10, ['ia-listo'])], pulls: [pull(20, 'feature/PSE-1', 'OPEN', { ci: 'pending' })] })
  check('1 PR abierto a la rama del ticket no es «en develop»', !withPr.landed && withPr.phase.includes('PR #20 → feature/PSE-1: CI ⏳'), withPr.phase)
  const landed = viewCloud({ issues: [issue(10, [], 'CLOSED')], pulls: [pull(20, 'feature/PSE-1', 'MERGED'), pull(21, 'develop', 'MERGED'), pull(22, 'staging', 'OPEN')] })
  check('1 mergeado en develop con staging abierto = en develop', landed.landed && landed.phase === 'Quedó en develop: toca validar en Dev', landed.phase)
  const blocked = viewCloud({ issues: [issue(10, ['ia-bloqueado'], 'OPEN', '¿Uso A o B?')], pulls: [] })
  check('1 bloqueado se detecta', blocked.blocked.length === 1 && !blocked.landed)
  const conflict = viewCloud({ issues: [issue(10, [], 'CLOSED')], pulls: [pull(21, 'develop', 'OPEN', { conflict: true })] })
  check('1 conflicto se detecta y no cuenta como en develop', conflict.conflicts.length === 1 && !conflict.landed && conflict.phase.includes('conflicto'))
  check('1 cambios solo desde la segunda lectura', cloudChanges(undefined, working.fingerprint).length === 0 && cloudChanges(working.fingerprint, withPr.fingerprint).length === 2)
}

// 1b. ia-fix trabado: etiqueta en el PR, intentos agotados o job que ia-fix no toca.
{
  const failed = failedChecks([
    { name: 'phpunit', conclusion: 'FAILURE' },
    { name: 'CI passed', conclusion: 'FAILURE' },
    { name: 'composer', conclusion: 'SUCCESS' },
  ])
  check('1b failedChecks ignora el agregador', failed.length === 1 && failed[0] === 'phpunit', failed.join(','))
  const base = { state: 'OPEN' as const, base: 'develop', ci: 'bad' as const }
  check('1b PR con ia-bloqueado usa el comentario de ia-fix', stuckReason({ ...base, labels: ['ia-bloqueado'], failed: ['phpunit'] }, '🚧 ia-fix descartó el cambio') === '🚧 ia-fix descartó el cambio')
  check('1b intentos agotados cuentan', !!stuckReason({ ...base, labels: ['ia-fix-3'], failed: ['phpcs'] }))
  check('1b solo infraestructura cuenta', (stuckReason({ ...base, labels: [], failed: ['composer-lint'] }) ?? '').includes('composer-lint'))
  check('1b fallo de calidad sin etiqueta: ia-fix aún puede actuar', stuckReason({ ...base, labels: [], failed: ['phpunit'] }) === undefined)
  check('1b staging no cuenta (es de Andrés)', stuckReason({ ...base, base: 'staging', labels: ['ia-bloqueado'], failed: ['composer-lint'] }) === undefined)
  check('1b CI verde no cuenta', stuckReason({ ...base, ci: 'ok', labels: ['ia-bloqueado'] }) === undefined)
  const view = viewCloud({ issues: [issue(10, ['ia-listo'])], pulls: [pull(21, 'develop', 'OPEN', { ci: 'bad', stuck: '🚧 ia-fix descartó el cambio' })] })
  check('1b la vista lo marca', view.stuck.length === 1 && view.phase.includes('ia-fix no pudo'), view.phase)
}

// 2. Runner en modo nube con claude falso: no toca el repositorio y espera en la nube.
const portalDir = join(ROOT, 'portal')
mkdirSync(portalDir)
const db = openDatabase(join(ROOT, 'db.sqlite'))
const now = new Date().toISOString()
const repo = db.insert(repositories).values({ name: 'unisabana', path: portalDir, baseBranch: 'staging', developmentBranch: 'develop', productionBranch: 'master', createdAt: now }).returning().get()
db.insert(agents).values({ slug: 'arriero-test', name: 'Arriero', role: 'Orquestador', definition: 'drupal-orchestrator', kind: 'lead', color: '#000', createdAt: now }).run()

let cloudNow: CloudSnapshot = { issues: [], pulls: [] }
const argvFile = join(ROOT, 'argv.json')
const runner = createAgentRunner(db, {
  claudeBin: FAKE,
  model: 'x',
  effort: 'low',
  runsDir: join(ROOT, 'runs'),
  watchdogMinutes: 1,
  retryBackoffMs: 10,
  jiraEnv: {},
  isCloudPortal: async () => true,
  cloudReader: async () => cloudNow,
  cloudPollMs: 0,
})
runner.setEnabled(true)

const plan = (status: string, summary: string) => {
  process.env.FAKE_PLAN = JSON.stringify({
    argvFile,
    output: { status, summary, question: '', files_changed: [], checks_run: [], deploy_notes: '', jira_comment_draft: '' },
  })
}
const task = () => db.select().from(agentTasks).where(eq(agentTasks.ticketKey, 'PSE-1')).get()!
const messages = () => db.select().from(agentMessages).all().map((row) => row.body)
const argv = () => JSON.parse(readFileSync(argvFile, 'utf8')) as string[]
const argAfter = (flag: string) => argv()[argv().indexOf(flag) + 1] ?? ''
const settle = async () => {
  for (let i = 0; i < 100 && ['running'].includes(task().status); i++) await sleep(100)
}
const runOnce = async () => {
  runner.tick()
  await sleep(200)
  await settle()
}

db.insert(agentTasks).values({ source: 'jira', sourceRef: 'jira:PSE-1', kind: 'code', title: 'Pastillas rotas', ticketKey: 'PSE-1', repositoryId: repo.id, priority: 0, status: 'queued', collaborators: [], createdAt: now }).run()
plan('cloud', 'Creé el issue #10 para ia-dev.')
await runOnce()
check('2 queda en la nube', task().status === 'waiting_cloud', task().status)
check('2 usa el prompt de trabajo por issues', argAfter('--append-system-prompt').includes('Este portal trabaja por issues en la nube'))
check('2 le da ia-nube y gh', argv().some((arg) => arg.startsWith('Bash(/Users/johan/.claude/bin/ia-nube')) && argv().includes('Bash(gh issue edit *)'))
check('2 no preparó el repositorio', !existsSync(join(portalDir, '.git')) && task().branch === 'feature/PSE-1', task().branch ?? '')
check('2 avisa que lo lanzó', messages().some((body) => body.startsWith('Lancé PSE-1 a la nube. Creé el issue #10')))

// 3. Vigía sin IA: avance normal no despierta al agente.
cloudNow = { issues: [issue(10, ['ia-trabajando'])], pulls: [] }
await runner.maintain()
check('3 muestra el avance', task().status === 'waiting_cloud' && task().phase === 'En la nube · #10 ia-dev trabajando', task().phase ?? '')
cloudNow = { issues: [issue(10, ['ia-listo'])], pulls: [pull(20, 'feature/PSE-1', 'OPEN', { ci: 'pending' })] }
await runner.maintain()
check('3 cuenta las novedades', task().status === 'waiting_cloud' && messages().some((body) => body.includes('Novedades en la nube de PSE-1') && body.includes('PR #20')))

// 4. ia-dev se bloquea: el agente vuelve con el aviso.
cloudNow = { issues: [issue(10, ['ia-bloqueado'], 'OPEN', '¿Uso el selector A o el B?')], pulls: [pull(20, 'feature/PSE-1', 'CLOSED')] }
await runner.maintain()
check('4 vuelve a la cola', task().status === 'queued' && task().phase === 'ia-dev se bloqueó: lo retomo', `${task().status} ${task().phase}`)
check('4 guarda el aviso aunque el servidor reinicie', (db.select().from(ingestState).where(eq(ingestState.key, `nudge:${task().id}`)).get()?.value ?? '').includes('¿Uso el selector A o el B?'))
plan('cloud', 'Escribí la decisión en #10 y lo relancé.')
await runOnce()
check('4 reanuda la sesión con el aviso', argv().includes('--resume') && argAfter('-p').includes('ia-bloqueado') && argAfter('-p').includes('selector A o el B'), argAfter('-p').slice(0, 200))
check('4 regresa a la nube', task().status === 'waiting_cloud')
await runner.maintain()
check('4 el mismo bloqueo no lo despierta dos veces', task().status === 'waiting_cloud', task().status)

// 5. Conflicto: se le avisa a Johan, el agente no se despierta.
cloudNow = { issues: [issue(10, [], 'CLOSED')], pulls: [pull(21, 'develop', 'OPEN', { conflict: true })] }
await runner.maintain()
check('5 avisa el conflicto', messages().some((body) => body.startsWith('El PR #21') && body.includes('conflicto')) && task().status === 'waiting_cloud')

// 5b. ia-fix trabado: despierta al agente para abrir la sub-issue, una sola vez por el mismo motivo.
cloudNow = { issues: [issue(10, ['ia-listo'])], pulls: [pull(21, 'develop', 'OPEN', { ci: 'bad', failed: ['phpunit'], stuck: '🚧 ia-fix descartó el cambio: toca módulos o temas que este PR no toca.' })] }
await runner.maintain()
check('5b vuelve a la cola', task().status === 'queued' && task().phase === 'ia-fix no pudo corregir el CI: lo retomo', `${task().status} ${task().phase}`)
plan('cloud', 'Creé la sub-issue #12 y dejé la nota en Jira.')
await runOnce()
check('5b el aviso llega con la falla', argAfter('-p').includes('IA-FIX-TRABADO') && argAfter('-p').includes('PR #21') && argAfter('-p').includes('fallan: phpunit'), argAfter('-p').slice(0, 300))
check('5b el prompt explica la sub-issue y la nota', argAfter('--append-system-prompt').includes('IA-FIX-TRABADO') && argAfter('--append-system-prompt').includes('--padre'))
check(
  '5b el aviso trae los pasos completos (una sesión reanudada no recibe el prompt nuevo)',
  argv().includes('--resume') && ['ALLOWED', '--padre', 'no crees la sub-issue', 'needs_user'].every((text) => argAfter('-p').includes(text)),
  argAfter('-p').slice(0, 300),
)
check(
  '5b el aviso pide nota y registro en Tempo con la hora de detección',
  /Detectado: \d{2}:\d{2}/.test(argAfter('-p')) && ['Falla de la nube', 'tempo -- --mine', '_UsodeIA_=Asistido con IA', '--yes'].every((text) => argAfter('-p').includes(text)),
  argAfter('-p').slice(0, 300),
)
check('5b puede registrar en Tempo', argv().some((arg) => arg.includes('run --silent tempo -- * --yes')) && argv().some((arg) => arg.includes('run --silent tempo -- --mine')))
await runner.maintain()
check('5b el mismo motivo no lo despierta dos veces', task().status === 'waiting_cloud', task().status)

// 6. Quedó en develop: vuelve a validar en Dev una sola vez.
cloudNow = { issues: [issue(10, [], 'CLOSED')], pulls: [pull(20, 'feature/PSE-1', 'MERGED'), pull(21, 'develop', 'MERGED'), pull(22, 'staging', 'OPEN')] }
await runner.maintain()
check('6 vuelve para validar en Dev', task().status === 'queued' && task().phase === 'Quedó en develop: retomo para validar en Dev', `${task().status} ${task().phase}`)
plan('cloud', 'Sigo esperando el despliegue.')
await runOnce()
await runner.maintain()
check('6 lo mismo no lo despierta otra vez', task().status === 'waiting_cloud', task().status)
plan('done', 'Validado en Dev con evidencia.')
cloudNow = { issues: [issue(10, [], 'CLOSED'), issue(11, [], 'CLOSED')], pulls: [pull(21, 'develop', 'MERGED'), pull(23, 'develop', 'MERGED')] }
await runner.maintain()
check('6 una sub-issue nueva que llega a develop sí lo despierta', task().status === 'queued')
await runOnce()
check('6 termina con done', task().status === 'done' && messages().some((body) => body.startsWith('Cerré PSE-1 (trabajo por issues en la nube).')), task().status)

// 7. Sin issues en GitHub dos veces: se lo pasa a Johan.
db.insert(agentTasks).values({ source: 'jira', sourceRef: 'jira:PSE-2', kind: 'code', title: 'Otro', ticketKey: 'PSE-2', repositoryId: repo.id, priority: 0, status: 'waiting_cloud', collaborators: [], createdAt: now }).run()
const second = () => db.select().from(agentTasks).where(eq(agentTasks.ticketKey, 'PSE-2')).get()!
cloudNow = { issues: [], pulls: [] }
await runner.maintain()
check('7 primera lectura vacía espera (índice de GitHub)', second().status === 'waiting_cloud')
await runner.maintain()
check('7 segunda lectura vacía le pregunta a Johan', second().status === 'waiting_user' && second().phase === 'Sin issue en la nube', `${second().status} ${second().phase}`)

console.log(`\n${passed} ok, ${failures.length} fallas`)
if (failures.length) {
  console.log(failures.join('\n'))
  process.exit(1)
}
process.exit(0)
