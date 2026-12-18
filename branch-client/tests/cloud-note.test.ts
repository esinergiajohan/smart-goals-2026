import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { dirname, join } from 'node:path'
import { eq } from 'drizzle-orm'
import { createAgentRunner } from '../server/agent-runner.ts'
import { type CloudCheck, checkCloud, cloudNote, type Gh } from '../server/cloud-check.ts'
import { openDatabase } from '../server/db/client.ts'
import { agentMessages, agents, agentTasks, repositories } from '../server/db/schema.ts'

const ROOT = mkdtempSync(join(process.env.TEST_TMP!, 'cloud-note-'))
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

const portal = (name: string, remote: string, files: Record<string, string> = {}) => {
  const base = join(ROOT, name)
  const origin = join(base, 'origin.git')
  const work = join(base, 'portal')
  mkdirSync(base, { recursive: true })
  execFileSync('git', ['init', '-q', '--bare', '-b', 'master', origin])
  execFileSync('git', ['clone', '-q', origin, work], { stdio: 'ignore' })
  sh(work, 'config', 'user.email', 't@t')
  sh(work, 'config', 'user.name', 't')
  writeFileSync(join(work, 'module.php'), '<?php\n')
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(work, path)), { recursive: true })
    writeFileSync(join(work, path), content)
  }
  sh(work, 'add', '-A')
  sh(work, 'commit', '-qm', 'base')
  sh(work, 'push', '-q', 'origin', 'master', 'master:develop')
  sh(work, 'fetch', '-q', 'origin')
  sh(work, 'remote', 'set-url', 'origin', remote)
  return { name, path: work, productionBranch: 'master', developmentBranch: 'develop' }
}

const fakeGh = (answers: Array<[RegExp, string | Error]>) => {
  const calls: string[] = []
  const gh: Gh = async (args) => {
    const line = args.join(' ')
    calls.push(line)
    const answer = answers.find(([pattern]) => pattern.test(line))?.[1]
    if (answer instanceof Error) throw answer
    if (answer === undefined) throw new Error(`gh sin respuesta para: ${line}`)
    return answer
  }
  return { gh, calls }
}

const IA_DEV_FILE = { '.github/workflows/ia-dev.yml': 'name: ia-dev\n' }

{
  const unab = portal('unab-intranet', 'git@github.com:esinergia-co/unab-intranet.git')
  const { gh, calls } = fakeGh([
    [/^workflow list/, JSON.stringify([{ path: '.github/workflows/agentic-implement.yml', state: 'active' }, { path: '.github/workflows/ci.yml', state: 'active' }])],
    [/^run list .*--workflow agentic-implement\.yml/, '[]'],
    [/^label list .*--search agentic-implement/, ''],
    [/^run list .*--workflow ci\.yml --branch master/, JSON.stringify([
      { conclusion: 'failure', status: 'completed', createdAt: '2026-12-16T15:00:00Z', url: 'https://github.com/esinergia-co/unab-intranet/actions/runs/49845748844', databaseId: 49845748844 },
      { conclusion: 'failure', status: 'completed', createdAt: '2026-12-10T15:00:00Z', url: 'https://github.com/esinergia-co/unab-intranet/actions/runs/48621863186', databaseId: 48621863186 },
    ])],
    [/^run view 49845748844/, JSON.stringify({ jobs: [
      { name: 'ci / Static (inputs, skips, prerequisites, secrets)', conclusion: 'failure' },
      { name: 'ci / Playwright', conclusion: 'skipped' },
      { name: 'ci / CI passed', conclusion: 'failure' },
    ] })],
  ])
  const result = await checkCloud(unab, 'local', gh)
  check('1 unab: la nube no se puede usar', result.status === 'unavailable', result.status)
  check('1 unab: dice que no tiene ia-dev y en qué ramas buscó', result.findings[0] === 'no tiene ia-dev: .github/workflows/ia-dev.yml no está en master ni en develop.', result.findings[0])
  check('1 unab: el loop agentic-implement nunca corrió y no tiene etiqueta', result.findings[1] === 'el loop agentic-implement existe, pero nunca ha corrido y la etiqueta agentic-implement no existe.', result.findings[1])
  check('1 unab: CI de master en rojo, con el job y desde cuándo', result.findings[2]?.startsWith('el CI de master está en rojo desde al menos el 10-dic en «ci / Static (inputs, skips, prerequisites, secrets)»') && !result.findings[2].includes('CI passed'), result.findings[2])
  const note = cloudNote(result)
  check('1 unab: la nota dice que se trabaja en local y lista lo que falla', note.startsWith('*Nube:* no se puede usar en unab-intranet; el ticket se trabaja en local. Lo que falla:\n* No tiene ia-dev') && note.split('\n').length === 4, note)
  check('1 unab: sin mención ni firma de IA', !/\[~accountid|claude|anthropic|apoyo de IA|inteligencia artificial/i.test(note))
  check('1 unab: solo lectura en GitHub', calls.every((line) => /^(workflow list|run list|run view|label list)/.test(line)), calls.join(' | '))
}

{
  const unisabana = portal('unisabana', 'git@github.com:esinergia-co/unisabana.git', IA_DEV_FILE)
  const { gh, calls } = fakeGh([
    [/^workflow list/, JSON.stringify([{ path: '.github/workflows/ia-dev.yml', state: 'active' }, { path: '.github/workflows/ci.yml', state: 'active' }])],
    [/^label list .*--search ia-dev/, JSON.stringify([{ name: 'ia-dev' }, { name: 'ia-dev-x' }])],
    [/^run list .*--workflow ia-dev\.yml/, JSON.stringify([
      { conclusion: 'skipped', status: 'completed', createdAt: '2026-12-18T17:32:00Z', url: 'u3' },
      { conclusion: 'success', status: 'completed', createdAt: '2026-12-18T17:04:00Z', url: 'u2' },
    ])],
  ])
  const result = await checkCloud(unisabana, 'cloud', gh)
  check('2 ia-dev sano: todo OK', result.status === 'ok' && result.findings.length === 0, JSON.stringify(result))
  check('2 ia-dev sano: la nota es corta y dice todo OK', cloudNote(result) === '*Nube:* todo OK con ia-dev en unisabana. El ticket se trabaja por issues en la nube.\n* ia-dev activo; última corrida el 18-dic (success).', cloudNote(result))
  check('2 ia-dev sano: no mira el CI de master (no alarma de más)', !calls.some((line) => line.includes('ci.yml')), calls.join(' | '))
}

{
  const caido = portal('caido', 'git@github.com:o/caido.git', IA_DEV_FILE)
  const { gh } = fakeGh([
    [/^workflow list/, JSON.stringify([{ path: '.github/workflows/ia-dev.yml', state: 'active' }, { path: '.github/workflows/ci.yml', state: 'active' }])],
    [/^label list/, JSON.stringify([{ name: 'ia-dev' }])],
    [/^run list .*--workflow ia-dev\.yml/, JSON.stringify([
      { conclusion: 'failure', status: 'completed', createdAt: '2026-12-18T15:00:00Z', url: 'https://github.com/o/caido/actions/runs/9' },
      { conclusion: 'cancelled', status: 'completed', createdAt: '2026-12-18T14:30:00Z', url: 'u8' },
      { conclusion: 'failure', status: 'completed', createdAt: '2026-12-18T14:00:00Z', url: 'u7' },
      { conclusion: 'success', status: 'completed', createdAt: '2026-12-17T14:00:00Z', url: 'u6' },
    ])],
    [/^run list .*--workflow ci\.yml/, JSON.stringify([{ conclusion: 'success', status: 'completed', createdAt: '2026-12-18T10:00:00Z', url: 'c1', databaseId: 1 }])],
  ])
  const result = await checkCloud(caido, 'cloud', gh)
  check('3 ia-dev fallando: dice cuántas corridas y cuál', result.status === 'issues' && result.findings[0] === 'las últimas 2 corridas de ia-dev fallaron (la más reciente el 18-dic: https://github.com/o/caido/actions/runs/9).', result.findings.join(' | '))
  check('3 CI de master en verde: no se menciona', result.findings.length === 1)
  check('3 la nota dice que va por la nube con problemas', cloudNote(result).startsWith('*Nube:* caido tiene ia-dev, pero falla esto. El ticket va por issues en la nube:\n* Las últimas 2 corridas'), cloudNote(result))
}

{
  const apagado = portal('apagado', 'https://github.com/o/apagado.git', IA_DEV_FILE)
  const { gh } = fakeGh([
    [/^workflow list/, JSON.stringify([{ path: '.github/workflows/ia-dev.yml', state: 'disabled_manually' }])],
    [/^label list/, ''],
    [/^run list .*--workflow ia-dev\.yml/, '[]'],
  ])
  const result = await checkCloud(apagado, 'cloud', gh)
  check('4 workflow desactivado, sin etiqueta y sin corridas', result.findings.join(' | ') === 'el workflow ia-dev está desactivado a mano en GitHub. | no existe la etiqueta ia-dev: los issues no entran a la cola. | ia-dev nunca ha corrido.', result.findings.join(' | '))
}

{
  const fsfb = portal('fsfb', 'fsfb@svn-21939.prod.hosting.acquia.com:fsfb.git')
  const redsalud = portal('redsalud', 'git@ssh.bitbucket.org:redsaludcchc/redsalud.cl-dxp-fullstack-drupal.git')
  const { gh, calls } = fakeGh([])
  const acquia = await checkCloud(fsfb, 'local', gh)
  const bitbucket = await checkCloud(redsalud, 'local', gh)
  check('5 Git de Acquia: no hay nube, sin preguntarle a GitHub', acquia.status === 'unavailable' && acquia.findings[0] === 'el repositorio está en el Git de Acquia: ia-dev solo funciona en GitHub.' && calls.length === 0, acquia.findings[0])
  check('5 Bitbucket: no hay nube', bitbucket.findings[0] === 'el repositorio está en Bitbucket: ia-dev solo funciona en GitHub.', bitbucket.findings[0])
}

{
  const sinAcceso = portal('sin-acceso', 'git@github.com:o/sin-acceso.git', IA_DEV_FILE)
  const { gh } = fakeGh([[/./, new Error('HTTP 404: Not Found')]])
  const result = await checkCloud(sinAcceso, 'cloud', gh)
  check('6 GitHub no responde: lo dice y no inventa', result.status === 'unknown' && result.findings[0] === 'no pude consultar GitHub (HTTP 404: Not Found).' && cloudNote(result).startsWith('*Nube:* no pude comprobar la nube de sin-acceso; el ticket se trabaja por issues en la nube.'), cloudNote(result))
}

{
  const notes: Array<{ method: string; url: string; body: { body: string; properties: Array<{ key: string; value: { internal: boolean } }> } }> = []
  const jira = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      const match = req.url?.match(/\/rest\/api\/2\/issue\/(PSE-4[0-9])\/comment(\/\d+)?$/)
      if (!match || !['POST', 'PUT'].includes(req.method ?? '')) return void res.writeHead(404).end('{}')
      notes.push({ method: req.method!, url: req.url!, body: JSON.parse(raw) })
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id: match[2]?.slice(1) ?? String(1000 + notes.length) }))
    })
  })
  await new Promise<void>((resolve) => jira.listen(0, '127.0.0.1', resolve))
  const jiraEnv = { JIRA_BASE_URL: `http://127.0.0.1:${(jira.address() as { port: number }).port}`, JIRA_EMAIL: 'a@b', JIRA_API_TOKEN: 'x' }

  const unab = portal('runner', 'git@github.com:esinergia-co/unab-intranet.git')
  sh(unab.path, 'remote', 'set-url', 'origin', join(ROOT, 'runner', 'origin.git'))
  const base = join(ROOT, 'runner')
  const db = openDatabase(join(base, 'db.sqlite'))
  const now = new Date().toISOString()
  db.insert(agents).values({ slug: 'lead-a', name: 'A', role: 'Orquestador', definition: 'drupal-orchestrator', kind: 'lead', color: '#000', createdAt: now }).run()
  const repo = db.insert(repositories).values({ name: 'unab-intranet', path: unab.path, baseBranch: 'staging', developmentBranch: 'develop', productionBranch: 'master', createdAt: now }).returning().get()
  mkdirSync(join(base, 'claude'))
  const routes: string[] = []
  const fixed: CloudCheck = { portal: 'unab-intranet', route: 'local', status: 'unavailable', findings: ['no tiene ia-dev: .github/workflows/ia-dev.yml no está en master ni en develop.'], facts: [] }
  const runner = createAgentRunner(db, {
    claudeBin: FAKE,
    claudeConfigDir: join(base, 'claude'),
    model: 'x',
    effort: 'low',
    runsDir: join(base, 'runs'),
    watchdogMinutes: 1,
    retryBackoffMs: 10,
    jiraEnv,
    cloudCheck: async (_repository, route) => {
      routes.push(route)
      return fixed
    },
  })
  runner.setEnabled(true)
  const task = (id: number) => db.select().from(agentTasks).where(eq(agentTasks.id, id)).get()!
  const messages = (id: number) => db.select().from(agentMessages).all().filter((row) => row.taskId === id).map((row) => row.body)
  const output = (status: string) => ({ status, summary: 'listo', question: status === 'done' ? '' : '¿sigo?', files_changed: [], checks_run: [], deploy_notes: '', jira_comment_draft: '' })
  const run = async (key: string, status: string, existing?: number) => {
    const id = existing ?? db.insert(agentTasks).values({ source: 'jira', kind: 'code', ticketKey: key, title: key, status: 'queued', collaborators: [], repositoryId: repo.id, createdAt: new Date().toISOString() }).returning().get().id
    process.env.FAKE_PLAN = JSON.stringify({ output: output(status) })
    runner.tick()
    const deadline = Date.now() + 20_000
    await sleep(50)
    while (Date.now() < deadline && ['queued', 'running'].includes(task(id).status)) await sleep(50)
    await sleep(100)
    return id
  }

  const first = await run('PSE-40', 'done')
  check('7 al arrancar deja una nota interna', notes.length === 1 && notes[0].method === 'POST' && notes[0].url.endsWith('/issue/PSE-40/comment') && notes[0].body.properties[0].value.internal === true, JSON.stringify(notes))
  check('7 la nota es la del chequeo', notes[0]?.body.body === cloudNote(fixed), notes[0]?.body.body)
  check('7 revisa la ruta que va a usar (local)', routes.join() === 'local')
  check('7 lo cuenta en el chat y el ticket sigue', task(first).status === 'done' && messages(first).some((body) => body.startsWith('Dejé la nota interna de la nube en PSE-40')), messages(first).join(' | '))

  await run('PSE-40', 'done')
  check('8 el mismo ticket otra vez: edita la nota, no la duplica', notes.length === 2 && notes[1].method === 'PUT' && notes[1].url.endsWith('/issue/PSE-40/comment/1001'), JSON.stringify(notes.map((note) => `${note.method} ${note.url}`)))

  const paused = await run('PSE-41', 'needs_user')
  db.update(agentTasks).set({ status: 'queued' }).where(eq(agentTasks.id, paused)).run()
  await run('PSE-41', 'done', paused)
  check('9 al reanudar no vuelve a dejar nota', notes.filter((note) => note.url.includes('PSE-41')).length === 1 && task(paused).status === 'done', JSON.stringify(notes.map((note) => note.url)))

  const failed = await run('PSE-99', 'done')
  check('10 si Jira falla, lo dice y sigue con el ticket', task(failed).status === 'done' && messages(failed).some((body) => body.startsWith('No pude dejar la nota interna de la nube en PSE-99')), messages(failed).join(' | '))
  jira.close()
}

console.log(`\n${passed} ok, ${failures.length} fallas`)
if (failures.length) {
  console.log(failures.join('\n'))
  process.exit(1)
}
process.exit(0)
