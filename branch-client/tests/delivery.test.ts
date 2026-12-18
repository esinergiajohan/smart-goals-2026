import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { createAgentRunner } from '../server/agent-runner.ts'
import { openDatabase } from '../server/db/client.ts'
import { agentMessages, agents, agentTasks, ingestState, repositories, reviews, tickets } from '../server/db/schema.ts'
import { createDelivery } from '../server/delivery.ts'
import { type Hosting, hostingFor, hostingKind, type PullInput } from '../server/delivery-hosting.ts'

const ROOT = mkdtempSync(join(process.env.TEST_TMP!, 'delivery-'))
const FAKE = join(import.meta.dirname, 'fake-claude.mjs')
const FAKE_GH = join(import.meta.dirname, 'fake-gh.mjs')
chmodSync(FAKE_GH, 0o755)
const sh = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const has = (cwd: string, ref: string) => {
  try {
    sh(cwd, 'rev-parse', '-q', '--verify', `${ref}^{commit}`)
    return true
  } catch {
    return false
  }
}
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const rejects = async (work: () => Promise<unknown>, pattern: RegExp) => {
  try {
    await work()
    return 'no lanzó error'
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return pattern.test(message) ? '' : message
  }
}

let passed = 0
const failures: string[] = []
const check = (name: string, ok: boolean, detail = '') => {
  if (ok) passed++
  else failures.push(`${name}${detail ? `: ${detail}` : ''}`)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? ` — ${detail}` : ''}`)
}

const jira = createServer((_req, res) => res.writeHead(404).end('{}'))
await new Promise<void>((resolve) => jira.listen(0, '127.0.0.1', resolve))
const jiraEnv = { JIRA_BASE_URL: `http://127.0.0.1:${(jira.address() as { port: number }).port}`, JIRA_EMAIL: 'a@b', JIRA_API_TOKEN: 'x' }

const done = (files: string[]) => ({ status: 'done', summary: 'listo', question: '', files_changed: files, checks_run: [], deploy_notes: 'drush cr en el sitio principal', jira_comment_draft: '' })

interface Options {
  stagingFile?: [string, string]
  canPush?: boolean
  cloud?: boolean
  redCi?: string
}

const setup = (name: string, options: Options = {}) => {
  const base = join(ROOT, name)
  const origin = join(base, 'origin.git')
  const work = join(base, 'portal')
  mkdirSync(base, { recursive: true })
  execFileSync('git', ['init', '-q', '--bare', '-b', 'master', origin])
  execFileSync('git', ['clone', '-q', origin, work], { stdio: 'ignore' })
  sh(work, 'config', 'user.email', 't@t')
  sh(work, 'config', 'user.name', 't')
  writeFileSync(join(work, 'composer.json'), '{}\n')
  writeFileSync(join(work, 'composer.lock'), '{"packages":[]}\n')
  writeFileSync(join(work, 'module.php'), '<?php\n')
  writeFileSync(join(work, 'theme.css'), 'a {}\n')
  sh(work, 'add', '-A')
  sh(work, 'commit', '-qm', 'base')
  sh(work, 'push', '-q', 'origin', 'master')
  for (const [branch, file, content] of [
    ['develop', 'dev.txt', 'dev\n'],
    ['staging', options.stagingFile?.[0] ?? 'stg.txt', options.stagingFile?.[1] ?? 'stg\n'],
  ]) {
    sh(work, 'checkout', '-q', '-b', branch, 'master')
    writeFileSync(join(work, file), content)
    sh(work, 'add', '-A')
    sh(work, 'commit', '-qm', `solo en ${branch}`)
    sh(work, 'push', '-q', 'origin', branch)
  }
  sh(work, 'checkout', '-q', 'master')

  const db = openDatabase(join(base, 'db.sqlite'))
  const now = new Date().toISOString()
  db.insert(agents).values({ slug: 'lead-a', name: 'A', role: 'Orquestador', definition: 'drupal-orchestrator', kind: 'lead', color: '#000', createdAt: now }).run()
  const repo = db.insert(repositories).values({ name, path: work, baseBranch: 'staging', developmentBranch: 'develop', productionBranch: 'master', createdAt: now }).returning().get()
  mkdirSync(join(base, 'claude'))
  const runner = createAgentRunner(db, {
    claudeBin: FAKE,
    claudeConfigDir: join(base, 'claude'),
    model: 'x',
    effort: 'low',
    runsDir: join(base, 'runs'),
    watchdogMinutes: 1,
    retryBackoffMs: 10,
    jiraEnv,
  })
  runner.setEnabled(true)

  const pulls: Array<PullInput & { number: number; open: boolean }> = []
  const hosting: Hosting = {
    kind: options.canPush === false ? 'acquia' : 'github',
    label: options.canPush === false ? 'Git de Acquia' : 'GitHub falso',
    canPush: options.canPush !== false,
    openPull: async (source, destination) => {
      const pull = pulls.find((item) => item.open && item.source === source && item.destination === destination)
      return pull ? { number: pull.number, url: `https://example.test/pull/${pull.number}` } : null
    },
    recentChecks: async (destination) => (options.redCi === destination ? { pull: 41, failing: ['gitleaks'] } : null),
    createPull: async (input) => {
      const number = pulls.length + 1
      pulls.push({ ...input, number, open: true })
      return { number, url: `https://example.test/pull/${number}` }
    },
  }
  const requested: string[] = []
  const delivery = createDelivery(db, {
    runsDir: join(base, 'deliveries'),
    bitbucketEnvFile: join(base, 'no-existe.env'),
    isCloudPortal: async () => Boolean(options.cloud),
    hosting: async () => hosting,
    requestReview: async (key) => {
      requested.push(key)
      return db.insert(reviews).values({ ticketKey: key, repositoryId: repo.id, role: 'test', branch: `feature/${key}-test`, base: 'master', status: 'queued', createdAt: new Date().toISOString() }).returning().get().id
    },
  })

  const task = (id: number) => db.select().from(agentTasks).where(eq(agentTasks.id, id)).get()!
  const state = (id: number) => delivery.list().find((item) => item.taskId === id)
  const messages = (id: number) => db.select().from(agentMessages).all().filter((row) => row.taskId === id).map((row) => row.body)
  const refs = () => sh(work, 'for-each-ref', '--format=%(refname) %(objectname)')
  const review = (id: number, decision: string, certified = true) =>
    db.update(reviews).set({ status: 'done', decision, certified, iteration: 1 }).where(eq(reviews.id, id)).run()

  const finish = async (key: string, plan: object) => {
    const row = db.insert(agentTasks).values({ source: 'jira', kind: 'code', ticketKey: key, title: `Corregir ${key}`, status: 'queued', collaborators: [], repositoryId: repo.id, createdAt: new Date().toISOString() }).returning().get()
    process.env.FAKE_PLAN = JSON.stringify(plan)
    runner.tick()
    const deadline = Date.now() + 20_000
    await sleep(50)
    while (Date.now() < deadline && task(row.id).status !== 'done' && task(row.id).status !== 'waiting_user') await sleep(50)
    await sleep(100)
    return row.id
  }

  const fakeDone = (key: string, files: Record<string, string>) =>
    db.insert(agentTasks).values({
      source: 'jira',
      kind: 'code',
      ticketKey: key,
      title: `Corregir ${key}`,
      status: 'done',
      collaborators: [],
      repositoryId: repo.id,
      branch: `feature/${key}`,
      leftovers: { before: [], files: [], deliverable: Object.keys(files) },
      createdAt: new Date().toISOString(),
    }).returning().get().id

  const branchWith = (key: string, files: Record<string, string>) => {
    sh(work, 'checkout', '-q', '-b', `feature/${key}`, 'origin/master')
    for (const [path, content] of Object.entries(files)) writeFileSync(join(work, path), content)
    return fakeDone(key, files)
  }

  return { db, work, origin, repo, delivery, pulls, requested, task, state, messages, refs, review, finish, branchWith, hosting }
}

{
  const t = setup('camino-completo')
  const id = await t.finish('PSE-1', { writes: [{ path: 'module.php', content: '<?php // arreglo\n' }], output: done(['module.php']) })
  check('1 el claude falso deja la tarea done con el cambio sin commit', t.task(id).status === 'done' && sh(t.work, 'status', '--porcelain') === 'M module.php', `${t.task(id).status} ${sh(t.work, 'status', '--porcelain')}`)
  writeFileSync(join(t.work, 'notas.txt'), 'mío\n')
  const refsBefore = t.refs()

  await t.delivery.plan(id)
  const plan = t.state(id)!.plan
  check('1 vista previa: solo el archivo de la entrega', JSON.stringify(plan.files) === '["module.php"]', JSON.stringify(plan.files))
  check('1 vista previa: avisa lo que no entra', plan.warnings.some((item) => item.includes('notas.txt')), plan.warnings.join(' | '))
  check('1 vista previa: -test, -dev y -stg entran limpio', plan.targets.length === 3 && plan.targets.every((target) => target.ok && target.outcome.startsWith('entra limpio')), JSON.stringify(plan.targets))
  check('1 vista previa: sin bloqueos', plan.blockers.length === 0, plan.blockers.join(' | '))
  const refsAfter = t.refs()
  check('1 vista previa: no crea ramas ni commits', refsAfter === refsBefore && sh(t.work, 'status', '--porcelain').includes('M module.php'), refsAfter.split('\n').filter((line) => !refsBefore.includes(line)).join(' | ') + ' // antes: ' + refsBefore.split('\n').filter((line) => !refsAfter.includes(line)).join(' | '))

  check('1 hash viejo: no confirma', (await rejects(() => t.delivery.confirm(id, 'otro', 'fix(PSE-1): x'), /cambió desde la vista previa/)) === '')
  check('1 firma de IA en el mensaje: no confirma', (await rejects(() => t.delivery.confirm(id, plan.hash, 'fix(PSE-1): hecho con Claude'), /firma/)) === '')
  check('1 promover antes de pr-review: no deja', (await rejects(() => t.delivery.promote(id), /pr-review aprobado/)) === '')

  await t.delivery.confirm(id, plan.hash, 'fix(PSE-1): corrige el módulo')
  check('1 commit solo con la entrega', sh(t.work, 'show', '--name-only', '--format=', 'HEAD') === 'module.php', sh(t.work, 'show', '--name-only', '--format=', 'HEAD'))
  check('1 mensaje exacto, sin firma', sh(t.work, 'log', '-1', '--format=%B') === 'fix(PSE-1): corrige el módulo')
  check('1 lo ajeno sigue sin commit', sh(t.work, 'status', '--porcelain') === '?? notas.txt', sh(t.work, 'status', '--porcelain'))
  check('1 sube la rama de trabajo', sh(t.origin, 'rev-parse', 'feature/PSE-1') === sh(t.work, 'rev-parse', 'feature/PSE-1'))
  check('1 la -test queda en local sobre master con cherry-pick', sh(t.work, 'rev-parse', 'feature/PSE-1-test^') === sh(t.work, 'rev-parse', 'origin/master') && sh(t.work, 'log', '-1', '--format=%B', 'feature/PSE-1-test').includes('(cherry picked from commit'))
  check('1 la -test no se sube', !has(t.origin, 'feature/PSE-1-test'))
  check('1 pide pr-review y registra la card', t.requested.join() === 'PSE-1' && JSON.stringify(t.db.select().from(tickets).where(eq(tickets.key, 'PSE-1')).get()?.branches) === '{"work":"feature/PSE-1","test":"feature/PSE-1-test"}')
  check('1 queda esperando pr-review', t.state(id)?.stage === 'reviewing')

  t.review(t.state(id)!.reviewId!, 'APROBADO PARA STAGING')
  t.delivery.tick()
  check('1 pr-review aprobado y certificado: lista para promover', t.state(id)?.stage === 'ready' && t.messages(id).some((body) => body.includes('Crear -dev/-stg y PR')), t.state(id)?.stage)

  await t.delivery.promote(id)
  check('1 -dev sale de develop con el cambio', sh(t.work, 'rev-parse', 'feature/PSE-1-dev^') === sh(t.work, 'rev-parse', 'origin/develop') && sh(t.work, 'show', 'feature/PSE-1-dev:module.php').includes('arreglo'))
  check('1 -stg sale de staging con el cambio', sh(t.work, 'rev-parse', 'feature/PSE-1-stg^') === sh(t.work, 'rev-parse', 'origin/staging') && sh(t.work, 'show', 'feature/PSE-1-stg:module.php').includes('arreglo'))
  check('1 -dev y -stg subidas', has(t.origin, 'feature/PSE-1-dev') && has(t.origin, 'feature/PSE-1-stg'))
  check('1 dos PR, hacia develop y staging, ninguno a master', t.pulls.map((pull) => `${pull.source}>${pull.destination}`).join() === 'feature/PSE-1-dev>develop,feature/PSE-1-stg>staging', t.pulls.map((pull) => pull.destination).join())
  check('1 el PR lleva pr-review y despliegue, sin firma', t.pulls[0].body.includes('🧪 pr-review: APROBADO PARA STAGING · certificada') && t.pulls[0].body.includes('drush cr en el sitio principal') && !/claude|generated with/i.test(t.pulls[0].body), t.pulls[0].body)
  check('1 título del PR = asunto del commit', t.pulls[0].title === 'fix(PSE-1): corrige el módulo', t.pulls[0].title)
  check('1 textos de Slack, primero DEV', /DEV https:\/\/example\.test\/pull\/1[\s\S]*STAGING https:\/\/example\.test\/pull\/2/.test(t.state(id)?.note ?? ''), t.state(id)?.note)
  check('1 card con las cuatro ramas', JSON.stringify(t.db.select().from(tickets).where(eq(tickets.key, 'PSE-1')).get()?.branches) === '{"work":"feature/PSE-1","test":"feature/PSE-1-test","dev":"feature/PSE-1-dev","stg":"feature/PSE-1-stg"}')
  check('1 entregada y sin moverse de la rama', t.state(id)?.stage === 'promoted' && sh(t.work, 'branch', '--show-current') === 'feature/PSE-1')

  writeFileSync(join(t.work, 'theme.css'), 'a { color: red; }\n')
  t.db.update(agentTasks).set({ leftovers: { before: [], files: [], deliverable: ['module.php', 'theme.css'] } }).where(eq(agentTasks.id, id)).run()
  await t.delivery.plan(id)
  const again = t.state(id)!.plan
  const dev = again.targets.find((target) => target.role === 'dev')
  check('2 segunda entrega: reutiliza -test y -dev con PR abierto', again.blockers.length === 0 && dev?.exists === 'remote' && dev.outcome.includes('PR #1 abierto'), JSON.stringify(again.targets) + again.blockers.join())
  await t.delivery.confirm(id, again.hash, 'fix(PSE-1): ajusta el color')
  check('2 la -test suma solo el commit nuevo', sh(t.work, 'rev-list', '--count', 'origin/master..feature/PSE-1-test') === '2')
  t.review(t.state(id)!.reviewId!, 'APROBADO PARA STAGING')
  t.delivery.tick()
  await t.delivery.promote(id)
  check('2 la -dev avanza sin force y sin PR nuevo', sh(t.origin, 'rev-list', '--count', 'develop..feature/PSE-1-dev') === '2' && t.pulls.length === 2 && t.state(id)?.pulls.every((pull) => !pull.created), `${t.pulls.length} ${JSON.stringify(t.state(id)?.pulls)}`)

  sh(t.work, 'commit', '-q', '--allow-empty', '-m', 'fix(PSE-1): otro')
  t.db.update(ingestState).set({ value: JSON.stringify({ ...t.state(id), stage: 'ready', reviewedHead: sh(t.work, 'rev-parse', 'HEAD^') }) }).where(eq(ingestState.key, `delivery:${id}`)).run()
  check('3 la rama cambió después de pr-review: no promueve', (await rejects(() => t.delivery.promote(id), /cambió después de pr-review/)) === '')
}

{
  const t = setup('rechazo')
  const id = t.branchWith('PSE-2', { 'module.php': '<?php // dos\n' })
  await t.delivery.plan(id)
  await t.delivery.confirm(id, t.state(id)!.plan.hash, 'fix(PSE-2): dos')
  t.review(t.state(id)!.reviewId!, 'RECHAZADO')
  t.delivery.tick()
  check('4 pr-review rechazado: no se promueve', t.state(id)?.stage === 'review_failed' && (await rejects(() => t.delivery.promote(id), /pr-review aprobado/)) === '')
  check('4 sin -dev ni -stg', !has(t.work, 'feature/PSE-2-dev') && !has(t.origin, 'feature/PSE-2-dev'))
}

{
  const t = setup('aprobado-sin-certificar')
  const id = t.branchWith('PSE-3', { 'module.php': '<?php // tres\n' })
  await t.delivery.plan(id)
  await t.delivery.confirm(id, t.state(id)!.plan.hash, 'fix(PSE-3): tres')
  t.review(t.state(id)!.reviewId!, 'APROBADO PARA STAGING', false)
  t.delivery.tick()
  check('5 aprobado sin certificar no cuenta', t.state(id)?.stage === 'review_failed')
}

{
  const t = setup('conflicto-en-staging', { stagingFile: ['module.php', '<?php // staging distinto\n'] })
  const id = t.branchWith('PSE-4', { 'module.php': '<?php // cuatro\n' })
  await t.delivery.plan(id)
  const plan = t.state(id)!.plan
  const stg = plan.targets.find((target) => target.role === 'stg')
  check('6 la vista previa anticipa el conflicto en staging', stg?.ok === false && stg.outcome.includes('conflicto') && stg.outcome.includes('module.php'), stg?.outcome)
  await t.delivery.confirm(id, plan.hash, 'fix(PSE-4): cuatro')
  t.review(t.state(id)!.reviewId!, 'APROBADO PARA STAGING')
  t.delivery.tick()
  await t.delivery.promote(id)
  check('6 crea la -dev y su PR, no la -stg', has(t.origin, 'feature/PSE-4-dev') && !has(t.work, 'feature/PSE-4-stg') && !has(t.origin, 'feature/PSE-4-stg') && t.pulls.length === 1)
  check('6 queda entregada en parte', t.state(id)?.stage === 'partial' && (t.state(id)?.note ?? '').includes('STAGING: no la armé'), t.state(id)?.note)
}

{
  const t = setup('composer')
  const id = t.branchWith('PSE-5', { 'composer.lock': '{"packages":["drupal/webform"]}\n' })
  await t.delivery.plan(id)
  const plan = t.state(id)!.plan
  check('7 composer: -test sí, -dev y -stg no van con cherry-pick', plan.targets.find((target) => target.role === 'test')?.ok === true && plan.targets.filter((target) => target.role !== 'test').every((target) => !target.ok && target.outcome.includes('promover-nube')))
  check('7 composer: predice composer install', plan.deploy.includes('composer install'))
}

{
  const t = setup('acquia', { canPush: false })
  const id = t.branchWith('PSE-6', { 'module.php': '<?php // seis\n' })
  await t.delivery.plan(id)
  await t.delivery.confirm(id, t.state(id)!.plan.hash, 'fix(PSE-6): seis')
  check('8 Git de Acquia: no sube la rama de trabajo', !has(t.origin, 'feature/PSE-6'))
  t.review(t.state(id)!.reviewId!, 'APROBADO PARA STAGING')
  t.delivery.tick()
  await t.delivery.promote(id)
  check('8 Git de Acquia: -dev y -stg solo en local, sin PR', has(t.work, 'feature/PSE-6-dev') && has(t.work, 'feature/PSE-6-stg') && !has(t.origin, 'feature/PSE-6-dev') && !has(t.origin, 'feature/PSE-6-stg') && t.pulls.length === 0)
  check('8 dice el push exacto para quien suba', (t.state(id)?.note ?? '').includes('git push origin refs/heads/feature/PSE-6-stg:refs/heads/feature/PSE-6-stg'), t.state(id)?.note)
}

{
  const t = setup('bloqueos', { cloud: true })
  const id = t.branchWith('PSE-7', { 'module.php': '<?php // siete\n', 'CLAUDE.md': 'reglas\n' })
  writeFileSync(join(t.work, 'theme.css'), 'b {}\n')
  sh(t.work, 'add', 'theme.css')
  await t.delivery.plan(id)
  const blockers = t.state(id)!.plan.blockers.join(' | ')
  check('9 portal con ia-dev: no se entrega aquí', blockers.includes('ia-dev'), blockers)
  check('9 CLAUDE.md nunca entra en un commit', blockers.includes('CLAUDE.md'), blockers)
  check('9 índice con cambios: bloquea', blockers.includes('índice'), blockers)
  check('9 con bloqueos no confirma', (await rejects(() => t.delivery.confirm(id, t.state(id)!.plan.hash, 'fix(PSE-7): siete'), /ia-dev/)) === '')
  check('9 no tocó nada', sh(t.work, 'log', '-1', '--format=%s') === 'base' && !has(t.origin, 'feature/PSE-7'))
}

{
  const t = setup('otra-rama-y-cambio-tardio')
  const id = t.branchWith('PSE-8', { 'module.php': '<?php // ocho\n' })
  await t.delivery.plan(id)
  const hash = t.state(id)!.plan.hash
  writeFileSync(join(t.work, 'module.php'), '<?php // ocho, otra vez\n')
  check('10 el archivo cambió después de la vista previa: no confirma', (await rejects(() => t.delivery.confirm(id, hash, 'fix(PSE-8): ocho'), /cambió desde la vista previa/)) === '')
  sh(t.work, 'stash', 'push', '-q', '-m', 'prueba')
  sh(t.work, 'checkout', '-q', 'master')
  sh(t.work, 'stash', 'pop', '-q')
  await t.delivery.plan(id)
  check('10 el portal en otra rama bloquea', t.state(id)!.plan.blockers.some((item) => item.includes('no en feature/PSE-8')), t.state(id)!.plan.blockers.join(' | '))
}

{
  const t = setup('tres-rondas')
  const id = t.branchWith('PSE-9', { 'module.php': '<?php // v1\n' })
  const cycle = async (message: string) => {
    await t.delivery.plan(id)
    const plan = t.state(id)!.plan
    await t.delivery.confirm(id, plan.hash, message)
    t.review(t.state(id)!.reviewId!, 'APROBADO PARA STAGING')
    t.delivery.tick()
    await t.delivery.promote(id)
    return plan
  }
  await cycle('fix(PSE-9): v1')
  writeFileSync(join(t.work, 'module.php'), '<?php // v2\n')
  sh(t.work, 'commit', '-qam', 'fix(PSE-9): v2')
  t.db.update(agentTasks).set({ leftovers: { before: [], files: [], deliverable: [] } }).where(eq(agentTasks.id, id)).run()
  const second = await cycle('fix(PSE-9): sin commit nuevo')
  check('14 segunda ronda: solo lleva el commit que falta', second.targets.every((target) => target.ok && target.outcome.startsWith('entra limpio (1 commit)')), JSON.stringify(second.targets.map((target) => target.outcome)))
  writeFileSync(join(t.work, 'theme.css'), 'a { color: blue; }\n')
  t.db.update(agentTasks).set({ leftovers: { before: [], files: [], deliverable: ['theme.css'] } }).where(eq(agentTasks.id, id)).run()
  await t.delivery.plan(id)
  const third = t.state(id)!.plan
  check('14 tercera ronda: no re-aplica commits que la -dev ya tiene con cambios encima', third.targets.every((target) => target.ok && target.outcome.startsWith('entra limpio (1 commit)')), JSON.stringify(third.targets.map((target) => target.outcome)))
}

{
  const t = setup('ci-heredado', { redCi: 'develop' })
  const id = t.branchWith('PSE-10', { 'module.php': '<?php // diez\n' })
  await t.delivery.plan(id)
  const plan = t.state(id)!.plan
  check('15 CI rojo de antes: avisa, no bloquea', plan.blockers.length === 0 && plan.warnings.some((item) => item.includes('#41') && item.includes('gitleaks') && item.includes('no es del ticket')), plan.warnings.join(' | '))
  check('15 CI rojo de antes: solo en el destino que lo tiene', Boolean(plan.targets.find((target) => target.role === 'dev')?.ci) && !plan.targets.find((target) => target.role === 'stg')?.ci)
  await t.delivery.confirm(id, plan.hash, 'fix(PSE-10): diez')
  t.review(t.state(id)!.reviewId!, 'APROBADO PARA STAGING')
  t.delivery.tick()
  await t.delivery.promote(id)
  const dev = t.pulls.find((pull) => pull.destination === 'develop')
  const stg = t.pulls.find((pull) => pull.destination === 'staging')
  check('15 el PR a develop dice que el rojo es heredado; el de staging no', Boolean(dev?.body.includes('CI heredado:') && dev.body.includes('gitleaks')) && !stg?.body.includes('CI heredado'), dev?.body)
}

{
  check('11 remoto de Acquia', hostingKind('fsfb@svn-21939.prod.hosting.acquia.com:fsfb.git') === 'acquia')
  check('11 remoto de GitHub', hostingKind('git@github.com:esinergia-co/unab-intranet.git') === 'github')
  check('11 remoto de Bitbucket', hostingKind('git@ssh.bitbucket.org:redsaludcchc/redsalud.cl-dxp-fullstack-drupal.git') === 'bitbucket')

  const repo = join(ROOT, 'gh-remote')
  execFileSync('git', ['init', '-q', repo])
  sh(repo, 'remote', 'add', 'origin', 'git@github.com:o/r.git')
  const log = join(ROOT, 'gh.log')
  process.env.FAKE_GH_LOG = log
  const github = await hostingFor(repo, { bitbucketEnvFile: '', ghBin: FAKE_GH })
  const open = await github.openPull('feature/X-1-dev', 'develop')
  const created = await github.createPull({ source: 'feature/X-1-dev', destination: 'develop', title: 'fix(X-1): y', body: 'cuerpo', workDir: ROOT })
  const calls = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as string[])
  check('12 GitHub: consulta el PR abierto con head y base', open === null && calls[0].join(' ').startsWith('pr list -R o/r --head feature/X-1-dev --base develop --state open'), calls[0]?.join(' '))
  process.env.FAKE_GH_CHECKS = JSON.stringify([
    { number: 9, statusCheckRollup: [] },
    { number: 8, statusCheckRollup: [{ name: 'CI / gitleaks', conclusion: 'FAILURE' }, { name: 'CI / phpcs', conclusion: 'SKIPPED' }, { context: 'Acquia', state: 'SUCCESS' }] },
  ])
  const red = await github.recentChecks('master')
  check('12 GitHub: lee los checks del último PR hacia el destino que los tiene', red?.pull === 8 && red.failing.join() === 'CI / gitleaks', JSON.stringify(red))
  process.env.FAKE_GH_CHECKS = JSON.stringify([{ number: 252, statusCheckRollup: [] }])
  check('12 GitHub: PR sin checks (develop de unab) no avisa', (await github.recentChecks('develop')) === null)
  check('12 GitHub: crea el PR con base, head y cuerpo en archivo', created.number === 77 && calls[1].join(' ').includes('pr create -R o/r --base develop --head feature/X-1-dev --title fix(X-1): y --body-file') && existsSync(calls[1].at(-1)!), calls[1]?.join(' '))

  const seen: Array<{ method: string; url: string; body: string }> = []
  const bitbucketApi = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', body })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      const url = decodeURIComponent(req.url ?? '')
      if (req.method !== 'GET') res.end('{"id":12,"links":{"html":{"href":"https://bitbucket.org/ws/r/pull-requests/12"}}}')
      else if (url.includes('/pullrequests/30/statuses')) res.end('{"values":[{"state":"FAILED","name":"Pipeline #77"},{"state":"SUCCESSFUL","name":"sonar"}]}')
      else if (url.includes('/statuses')) res.end('{"values":[]}')
      else if (url.includes('destination.branch.name="develop"') && !url.includes('source.')) res.end('{"values":[{"id":31,"links":{"html":{"href":"x"}}},{"id":30,"links":{"html":{"href":"y"}}}]}')
      else res.end('{"values":[]}')
    })
  })
  await new Promise<void>((resolve) => bitbucketApi.listen(0, '127.0.0.1', resolve))
  const envFile = join(ROOT, 'bitbucket.env')
  writeFileSync(envFile, 'BITBUCKET_EMAIL=a@b\nBITBUCKET_TOKEN=secreto\n')
  sh(repo, 'remote', 'set-url', 'origin', 'git@bitbucket.org:ws/r.git')
  const bitbucket = await hostingFor(repo, { bitbucketEnvFile: envFile, bitbucketApi: `http://127.0.0.1:${(bitbucketApi.address() as { port: number }).port}` })
  const none = await bitbucket.openPull('feature/X-1-stg', 'staging')
  const pull = await bitbucket.createPull({ source: 'feature/X-1-stg', destination: 'staging', title: 'fix(X-1): y', body: 'cuerpo', workDir: ROOT })
  const bitbucketRed = await bitbucket.recentChecks('develop')
  bitbucketApi.close()
  check('13 Bitbucket: salta el PR sin estados y lee el pipeline en rojo del anterior', bitbucketRed?.pull === 30 && bitbucketRed.failing.join() === 'Pipeline #77', JSON.stringify(bitbucketRed))
  check('13 Bitbucket: consulta abiertos por origen y destino', none === null && decodeURIComponent(seen[0].url).includes('source.branch.name="feature/X-1-stg" AND destination.branch.name="staging" AND state="OPEN"'), seen[0]?.url)
  check('13 Bitbucket: crea el PR hacia staging', pull.number === 12 && JSON.parse(seen[1].body).destination.branch.name === 'staging' && JSON.parse(seen[1].body).source.branch.name === 'feature/X-1-stg', seen[1]?.body)
  sh(repo, 'remote', 'set-url', 'origin', 'fsfb@svn-21939.prod.hosting.acquia.com:fsfb.git')
  const acquia = await hostingFor(repo, { bitbucketEnvFile: envFile })
  check('13 Acquia: no sube ni abre PR', acquia.kind === 'acquia' && !acquia.canPush && (await rejects(() => acquia.createPull({ source: 'a', destination: 'b', title: 't', body: 'b', workDir: ROOT }), /no sube ramas/)) === '')
}

jira.close()
console.log(`\n${passed} ok, ${failures.length} fallas`)
if (failures.length) {
  console.log(failures.join('\n'))
  process.exit(1)
}
process.exit(0)
