import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { createAgentRunner } from '../server/agent-runner.ts'
import { openDatabase } from '../server/db/client.ts'
import { agentMessages, agents, agentTasks, ingestState, portalHolds, portalTicketConfig, repositories, tickets } from '../server/db/schema.ts'

const ROOT = mkdtempSync(join(process.env.TEST_TMP!, 'run-'))
const FAKE = join(import.meta.dirname, 'fake-claude.mjs')
const sh = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

let passed = 0
const failures: string[] = []
const check = (name: string, ok: boolean, detail = '') => {
  if (ok) passed++
  else failures.push(`${name}${detail ? `: ${detail}` : ''}`)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? ` — ${detail}` : ''}`)
}

const jira = new Map<string, string | null>()
const server = createServer((req, res) => {
  const key = req.url?.match(/issue\/([A-Z]+-\d+)/)?.[1] ?? ''
  if (!jira.has(key)) {
    res.writeHead(404).end('{}')
    return
  }
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ fields: { customfield_10484: jira.get(key) ? { value: jira.get(key) } : null, summary: key, status: { name: 'En curso' } } }))
})
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = (server.address() as { port: number }).port

const setup = (name: string, masterOnly: Record<string, string> = {}) => {
  const base = join(ROOT, name)
  const origin = join(base, 'origin.git')
  const work = join(base, 'portal')
  mkdirSync(base, { recursive: true })
  execFileSync('git', ['init', '-q', '--bare', '-b', 'master', origin])
  execFileSync('git', ['clone', '-q', origin, work], { stdio: 'ignore' })
  sh(work, 'config', 'user.email', 't@t')
  sh(work, 'config', 'user.name', 't')
  writeFileSync(join(work, 'composer.json'), '{}\n')
  writeFileSync(join(work, 'module.php'), '<?php\n')
  sh(work, 'add', '-A')
  sh(work, 'commit', '-qm', 'base')
  sh(work, 'branch', 'feature/OLD-1')
  if (Object.keys(masterOnly).length) {
    for (const [path, content] of Object.entries(masterOnly)) {
      mkdirSync(join(work, path, '..'), { recursive: true })
      writeFileSync(join(work, path), content)
    }
    sh(work, 'add', '-A')
    sh(work, 'commit', '-qm', 'solo en master')
  }
  sh(work, 'push', '-q', 'origin', 'master')
  sh(work, 'checkout', '-q', 'feature/OLD-1')

  const db = openDatabase(join(base, 'db.sqlite'))
  const now = new Date().toISOString()
  if (!db.select().from(agents).all().some((row) => row.kind === 'lead')) {
    db.insert(agents).values({ slug: 'lead-a', name: 'A', role: 'Orquestador', definition: 'drupal-orchestrator', kind: 'lead', color: '#000', createdAt: now }).run()
  }
  const repo = db.insert(repositories).values({ name, path: work, baseBranch: 'master', developmentBranch: 'develop', productionBranch: 'master', createdAt: now }).returning().get()
  db.insert(portalTicketConfig).values({ repositoryId: repo.id, application: `App ${name}`, customerAccount: 'x', tempoAccountId: 1, tempoAccountName: 'x' }).run()
  const claudeConfigDir = join(base, 'claude')
  mkdirSync(claudeConfigDir)
  const runner = createAgentRunner(db, {
    claudeBin: FAKE,
    claudeConfigDir,
    model: 'x',
    effort: 'low',
    runsDir: join(base, 'runs'),
    watchdogMinutes: 1,
    retryBackoffMs: 10,
    jiraEnv: { JIRA_BASE_URL: `http://127.0.0.1:${port}`, JIRA_EMAIL: 'a@b', JIRA_API_TOKEN: 'x' },
  })
  runner.setEnabled(true)
  const enqueue = (key: string, values: Partial<typeof agentTasks.$inferInsert> = {}) =>
    db.insert(agentTasks).values({ source: 'jira', kind: 'code', ticketKey: key, title: key, status: 'queued', collaborators: [], repositoryId: repo.id, createdAt: new Date().toISOString(), ...values }).returning().get()
  const task = (id: number) => db.select().from(agentTasks).where(eq(agentTasks.id, id)).get()!
  const messages = (id?: number) =>
    db
      .select()
      .from(agentMessages)
      .all()
      .filter((row) => id === undefined || row.taskId === id)
      .map((row) => row.body)
  const holds = () => db.select().from(portalHolds).all()
  const status = () => execFileSync('git', ['-C', work, 'status', '--porcelain', '-uall'], { encoding: 'utf8' })
  const stashes = () => sh(work, 'stash', 'list')
  const run = async (plan: object, until = (id: number) => task(id).status !== 'running', id?: number) => {
    process.env.FAKE_PLAN = JSON.stringify(plan)
    runner.tick()
    const deadline = Date.now() + 20_000
    await sleep(50)
    while (Date.now() < deadline) {
      const running = db.select().from(agentTasks).all().filter((row) => row.status === 'running')
      if (!running.length && (id === undefined || until(id))) break
      await sleep(50)
    }
    await sleep(100)
  }
  return { db, runner, work, repo, enqueue, task, messages, holds, status, stashes, run, base }
}

const done = (files: string[], status = 'done') => ({
  status,
  summary: 'listo',
  question: status === 'done' ? '' : '¿sigo?',
  files_changed: files,
  checks_run: [],
  deploy_notes: '',
  jira_comment_draft: '',
})

{
  const t = setup('residuo-al-terminar')
  const a = t.enqueue('PSE-1')
  await t.run({ writes: [{ path: 'module.php', content: '<?php // fix\n' }, { path: 'patches.lock.json', content: '{"x":1}\n' }], output: done(['module.php']) }, undefined, a.id)
  check('1 tarea done', t.task(a.id).status === 'done', t.task(a.id).status)
  check('1 entrega queda sin commit', t.status().includes(' M module.php'), t.status())
  check('1 resto guardado en stash', !t.status().includes('patches.lock.json') && t.stashes().includes('branch-manager: restos de PSE-1'), t.stashes())
  check('1 avisa qué guardó', t.messages(a.id).some((body) => body.includes('Guardé en stash') && body.includes('patches.lock.json')))
  check('1 registra leftovers', Boolean(t.task(a.id).leftovers?.files.some((file) => file.path === 'module.php')))

  const b = t.enqueue('PSE-2')
  await t.run({ output: done([]) }, undefined, b.id)
  check('2 entrega ajena bloquea el portal', t.task(b.id).status === 'queued' && t.holds().length === 1, `${t.task(b.id).status} holds=${t.holds().length}`)
  check('2 mensaje dice que es entrega de PSE-1', t.messages(b.id).some((body) => body.includes('module.php: entrega de PSE-1')), t.messages(b.id).join(' | '))
  check('2 no stashea la entrega', t.status().includes(' M module.php'))

  sh(t.work, 'commit', '-qam', 'PSE-1')
  await t.runner.maintain()
  check('3 commit libera el portal', t.holds().length === 0)
  await t.run({ output: done([]) }, undefined, b.id)
  check('3 la tarea siguiente arranca y termina', t.task(b.id).status === 'done' && t.task(b.id).branch === 'feature/PSE-2', `${t.task(b.id).status} ${t.task(b.id).branch}`)
}

{
  const t = setup('archivo-de-johan')
  writeFileSync(join(t.work, 'notas.txt'), 'mío\n')
  const a = t.enqueue('PSE-3')
  await t.run({ output: done([]) }, undefined, a.id)
  check('4 archivo sin dueño bloquea', t.task(a.id).status === 'queued' && t.holds().length === 1)
  check('4 dice que lo trata como tuyo', t.messages(a.id).some((body) => body.includes('notas.txt: no sé de quién es')))
  check('4 no toca el archivo ni stashea', existsSync(join(t.work, 'notas.txt')) && t.stashes() === '')
}

{
  const t = setup('legado-con-rastro', { 'patches.lock.json': '{"master":1}\n' })
  const outputDir = join(t.base, 'runs', 'PSE-OLD', 'x')
  mkdirSync(outputDir, { recursive: true })
  await sleep(20)
  writeFileSync(join(t.work, 'patches.lock.json'), '{"generado":1}\n')
  writeFileSync(join(outputDir, 'stream.jsonl'), JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ddev composer install --no-interaction' } }] } }) + '\n')
  t.enqueue('PSE-OLD', { status: 'done', outputDir, finishedAt: new Date().toISOString() })
  const a = t.enqueue('PSE-4')
  await t.run({ output: done([]) }, undefined, a.id)
  check('5 resto heredado se investiga y se guarda', t.stashes().includes('restos de PSE-OLD'), t.stashes())
  check('5 explica la evidencia', t.messages().some((body) => body.includes('composer install')), t.messages().join(' | '))
  check('5 la tarea arranca en su rama (checkout ya no choca)', t.task(a.id).status === 'done' && t.task(a.id).branch === 'feature/PSE-4', `${t.task(a.id).status} ${t.task(a.id).error ?? ''}`)
}

{
  const t = setup('edit-no-listado')
  const a = t.enqueue('PSE-30')
  await t.run({ writes: [{ path: 'module.php', content: '<?php // olvidado\n' }, { path: 'build.css', content: 'x' }], edits: ['module.php'], output: done([]) }, undefined, a.id)
  check('15 lo editado con Edit cuenta como entrega aunque no esté en files_changed', t.status().includes(' M module.php') && !t.status().includes('build.css') && t.stashes().includes('restos de PSE-30'), `${t.status()} ${t.stashes()}`)
}

for (const via of ['files_changed', 'Edit']) {
  const t = setup(`legado-entrega-${via}`)
  const outputDir = join(t.base, 'runs', 'PSE-OLD', 'x')
  mkdirSync(outputDir, { recursive: true })
  await sleep(20)
  writeFileSync(join(t.work, 'module.php'), '<?php // entrega vieja\n')
  writeFileSync(join(t.work, 'patches.lock.json'), '{}\n')
  const lines = [
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ddev composer install' } }] } },
    via === 'Edit'
      ? { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: join(t.work, 'module.php') } }] } }
      : { type: 'result', structured_output: { files_changed: [join(t.work, 'module.php')] } },
  ]
  writeFileSync(join(outputDir, 'stream.jsonl'), lines.map((line) => JSON.stringify(line)).join('\n') + '\n')
  t.enqueue('PSE-OLD', { status: 'done', outputDir })
  const a = t.enqueue('PSE-4B')
  await t.run({ output: done([]) }, undefined, a.id)
  check(`5b entrega heredada (${via}) no se stashea`, t.status().includes(' M module.php') && t.task(a.id).status === 'queued', `${t.status()} ${t.task(a.id).status}`)
  check(`5b el resto del generador sí (${via})`, t.stashes().includes('restos de PSE-OLD') && !t.status().includes('patches.lock.json'), t.stashes())
  check(`5b el mensaje nombra la entrega (${via})`, t.messages(a.id).some((body) => body.includes('module.php: entrega de PSE-OLD')), t.messages(a.id).join(' | '))
}

{
  const t = setup('legado-fuera-de-ventana')
  writeFileSync(join(t.work, 'viejo.json'), '{}\n')
  const old = (Date.now() - 3 * 3600_000) / 1000
  utimesSync(join(t.work, 'viejo.json'), old, old)
  const outputDir = join(t.base, 'runs', 'PSE-OLD', 'x')
  mkdirSync(outputDir, { recursive: true })
  writeFileSync(join(outputDir, 'stream.jsonl'), '{"command":"composer install"}\n')
  t.enqueue('PSE-OLD', { status: 'done', outputDir })
  const a = t.enqueue('PSE-5')
  await t.run({ output: done([]) }, undefined, a.id)
  check('6 fuera de la ventana no se atribuye', t.task(a.id).status === 'queued' && t.stashes() === '' && t.messages(a.id).some((body) => body.includes('viejo.json: no sé de quién es')))
}

{
  const t = setup('resto-modificado-despues')
  const a = t.enqueue('PSE-6')
  await t.run({ writes: [{ path: 'module.php', content: '<?php // a\n' }], output: done(['module.php']) }, undefined, a.id)
  sh(t.work, 'commit', '-qam', 'entrega')
  t.db.update(agentTasks).set({ leftovers: { before: [], files: [{ path: 'gen.txt', hash: 'abc' }], deliverable: [] } }).where(eq(agentTasks.id, a.id)).run()
  writeFileSync(join(t.work, 'gen.txt'), 'editado por Johan\n')
  const b = t.enqueue('PSE-7')
  await t.run({ output: done([]) }, undefined, b.id)
  check('7 resto con hash distinto no se stashea', t.task(b.id).status === 'queued' && t.stashes() === '' && t.messages(b.id).some((body) => body.includes('después de que el agente terminó')), t.messages(b.id).join(' | '))
}

{
  const t = setup('tarea-abierta')
  const a = t.enqueue('PSE-8')
  await t.run({ writes: [{ path: 'module.php', content: '<?php // wip\n' }], output: done(['module.php'], 'needs_user') }, undefined, a.id)
  check('8 needs_user queda esperando', t.task(a.id).status === 'waiting_user')
  const b = t.enqueue('PSE-9')
  await t.run({ output: done([]) }, undefined, b.id)
  check('8 el portal queda reservado para la tarea abierta', t.task(b.id).status === 'queued' && !t.task(b.id).branch && t.status().includes(' M module.php'), `${t.task(b.id).status} ${t.task(b.id).branch}`)
  check('8 no stashea trabajo en curso', t.stashes() === '')
}

{
  const t = setup('limite-de-uso')
  const a = t.enqueue('PSE-10')
  await t.run({ writes: [{ path: 'module.php', content: '<?php // a medias\n' }, { path: 'patches.lock.json', content: '{}' }], error: "You've hit your 5-hour limit · resets 5:50pm (America/Bogota)" }, undefined, a.id)
  check('9 corte por límite vuelve a la cola', t.task(a.id).status === 'queued' && t.task(a.id).phase === 'En pausa: límite de uso', `${t.task(a.id).status} ${t.task(a.id).phase}`)
  check('9 no stashea nada al cortar', t.stashes() === '' && t.status().includes('patches.lock.json'))
  check('9 registra lo que lleva', (t.task(a.id).leftovers?.files.length ?? 0) === 2)
  t.db.update(ingestState).set({ value: new Date(0).toISOString() }).where(eq(ingestState.key, 'usageLimitUntil')).run()
  await t.run({ output: done(['module.php']) }, undefined, a.id)
  check('9 al reanudar y terminar guarda el resto de la corrida cortada', t.task(a.id).status === 'done' && t.stashes().includes('restos de PSE-10') && !t.status().includes('patches.lock.json') && t.status().includes(' M module.php'), `${t.task(a.id).status} ${t.stashes()} ${t.status()}`)
}

{
  const t = setup('mezcla')
  const a = t.enqueue('PSE-11')
  await t.run({ writes: [{ path: 'module.php', content: '<?php // x\n' }], output: done(['module.php']) }, undefined, a.id)
  sh(t.work, 'commit', '-qam', 'entrega')
  t.db.update(agentTasks).set({ status: 'failed' }).where(eq(agentTasks.id, a.id)).run()
  const left = t.db.select().from(agentTasks).where(eq(agentTasks.id, a.id)).get()!
  writeFileSync(join(t.work, 'resto.json'), '{}\n')
  const hash = sh(t.work, 'hash-object', 'resto.json')
  t.db.update(agentTasks).set({ leftovers: { ...left.leftovers!, files: [{ path: 'resto.json', hash }] } }).where(eq(agentTasks.id, a.id)).run()
  writeFileSync(join(t.work, 'mio.txt'), 'x\n')
  const b = t.enqueue('PSE-12')
  await t.run({ output: done([]) }, undefined, b.id)
  check('10 mezcla: guarda el resto', t.stashes().includes('restos de PSE-11') && !t.status().includes('resto.json'), t.stashes())
  check('10 mezcla: lo tuyo bloquea y no se toca', t.task(b.id).status === 'queued' && t.status().includes('mio.txt'))
  check('10 mezcla: el mensaje solo nombra lo tuyo', t.messages(b.id).some((body) => body.includes('mio.txt') && !body.includes('resto.json')))
}

{
  const t = setup('libera-por-resto')
  const a = t.enqueue('PSE-13')
  await t.run({ output: done([]) }, undefined, a.id)
  writeFileSync(join(t.work, 'notas.txt'), 'x\n')
  const b = t.enqueue('PSE-14')
  await t.run({ output: done([]) }, undefined, b.id)
  check('11 bloqueado por archivo sin dueño', t.holds().length === 1)
  const hash = sh(t.work, 'hash-object', 'notas.txt')
  t.db.update(agentTasks).set({ leftovers: { before: [], files: [{ path: 'notas.txt', hash }], deliverable: [] } }).where(eq(agentTasks.id, a.id)).run()
  await t.runner.maintain()
  check('11 maintain libera si todo es resto', t.holds().length === 0)
  await t.run({ output: done([]) }, undefined, b.id)
  check('11 y luego lo guarda y arranca', t.task(b.id).status === 'done' && t.stashes().includes('restos de PSE-13'), `${t.task(b.id).status} ${t.stashes()}`)
}

{
  const t = setup('stashes-previos')
  const a = t.enqueue('PSE-15')
  await t.run({ writes: [{ path: 'build.css', content: 'x' }], output: done([]) }, undefined, a.id)
  const first = sh(t.work, 'stash', 'list', '--format=%H')
  const b = t.enqueue('PSE-15B')
  await t.run({ writes: [{ path: 'build2.css', content: 'y' }], output: done([]) }, undefined, b.id)
  const list = t.stashes()
  check('12 cada stash nuevo no toca los anteriores', list.split('\n').length === 2 && sh(t.work, 'stash', 'list', '--format=%H').split('\n')[1] === first && list.includes('restos de PSE-15B'), list)
}

{
  const t = setup('checkout-choca', { 'recipes/a.txt': 'master\n' })
  mkdirSync(join(t.work, 'recipes'), { recursive: true })
  writeFileSync(join(t.work, 'recipes', 'a.txt'), 'local\n')
  const a = t.enqueue('PSE-16')
  await t.run({ output: done([]) }, undefined, a.id)
  check('13 choque de checkout es portal en uso con el archivo', t.task(a.id).status === 'queued' && t.messages(a.id).some((body) => body.includes('recipes/a.txt')), t.messages(a.id).join(' | '))
}

{
  const t = setup('portal-por-jira')
  jira.set('PSE-20', 'App portal-por-jira')
  jira.set('PSE-21', 'Aplicación desconocida')
  jira.set('PSE-22', null)
  const a = t.enqueue('PSE-20', { repositoryId: null })
  const b = t.enqueue('PSE-21', { repositoryId: null })
  const c = t.enqueue('PSE-22', { repositoryId: null })
  t.db.insert(tickets).values({ key: 'PSE-23', summary: 'x', created: 'x', updated: 'x', addedAt: 'x', repositoryId: t.repo.id }).run()
  const d = t.enqueue('PSE-23', { repositoryId: null })
  await t.runner.maintain()
  check('14 asigna por el campo Aplicación', t.task(a.id).repositoryId === t.repo.id && t.messages(a.id).some((body) => body.includes('según el campo Aplicación')))
  check('14 aplicación sin portal avisa', !t.task(b.id).repositoryId && t.messages(b.id).some((body) => body.includes('«Aplicación desconocida»')))
  check('14 aplicación vacía avisa', !t.task(c.id).repositoryId && t.messages(c.id).some((body) => body.includes('está vacío')))
  check('14 usa la card si existe', t.task(d.id).repositoryId === t.repo.id && t.messages(d.id).some((body) => body.includes('el de su card')))
  await t.runner.maintain()
  check('14 no repite el aviso', t.messages(b.id).length === 1)
}

server.close()
console.log(`\n${passed} ok, ${failures.length} fallas`)
if (failures.length) {
  console.log(failures.join('\n'))
  process.exit(1)
}
process.exit(0)
