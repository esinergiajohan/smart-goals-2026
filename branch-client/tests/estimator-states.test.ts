import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { openDatabase } from '../server/db/client.ts'
import { blockClock, buildTimeline, createEstimator, parseEstimateInput } from '../server/estimator.ts'

const ROOT = mkdtempSync(join(process.env.TEST_TMP!, 'estimator-'))
const db = openDatabase(join(ROOT, 'test.db'))
const estimator = createEstimator(db, {} as never, { claudeBin: 'false', model: 'x', effort: 'low', agentModel: 'x', agentEffort: 'low', runsDir: ROOT })

let passed = 0
const failures: string[] = []
const check = (name: string, ok: boolean, detail = '') => {
  if (ok) passed++
  else failures.push(`${name}${detail ? `: ${detail}` : ''}`)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? ` — ${detail}` : ''}`)
}
const status = (error: unknown) => (error as { status?: number }).status
const find = (key: string) => estimator.list().find((item) => item.ticketKey === key)!
const estimate = (ticketKey: string) =>
  estimator.record(parseEstimateInput({ ticketKey, hours: 2, breakdown: [{ block: 'Uno', hours: 1 }, { block: 'Dos', hours: 1 }] }))

estimate('ABC-1')
check('1 nueva estimación abre un tramo activo', find('ABC-1').timeline.history.length === 1 && find('ABC-1').timeline.history[0].state === 'active')

estimator.setBlock('ABC-1', '1', 'in_progress')
estimate('ABC-2')
estimator.setBlock('ABC-2', '1', 'in_progress')
const paused = find('ABC-1')
const last = paused.timeline.history.at(-1)!
check('2 cambiar de ticket pausa el anterior', paused.state === 'paused' && last.reason === 'ticket' && last.otherTicket === 'ABC-2' && last.note === 'Cambio a ABC-2', JSON.stringify(last))
check('2 el ticket nuevo sigue activo', find('ABC-2').state === 'active')

estimator.setBlock('ABC-1', '1', 'in_progress')
check('3 retomar un bloque reactiva el ticket', find('ABC-1').state === 'active' && find('ABC-1').timeline.history.at(-1)!.state === 'active')
check('3 y pausa el otro', find('ABC-2').state === 'paused' && find('ABC-2').timeline.history.at(-1)!.otherTicket === 'ABC-1')

estimator.setState('ABC-1', 'blocked', 'Esperando la base de datos', 'persona')
const blocked = find('ABC-1')
check('4 bloqueo con motivo', blocked.state === 'blocked' && blocked.stateReason === 'persona' && blocked.timeline.history.at(-1)!.note === 'Esperando la base de datos')
const before = blocked.timeline.history.length
estimator.setState('ABC-1', 'blocked', 'Esperando la base de datos y accesos', 'accesos')
check('5 actualizar el motivo no abre otro tramo', find('ABC-1').timeline.history.length === before && find('ABC-1').stateReason === 'accesos')

let error: unknown
try {
  estimator.setState('ABC-1', 'paused', undefined, 'ticket')
} catch (caught) {
  error = caught
}
check('6 cambio de ticket sin --to se rechaza', status(error) === 400)
error = undefined
try {
  estimator.setState('ABC-1', 'paused', 'x', 'vacaciones')
} catch (caught) {
  error = caught
}
check('7 motivo desconocido se rechaza', status(error) === 400)
estimator.setState('ABC-1', 'paused', undefined, undefined, 'abc-9')
check('8 --to solo implica motivo ticket', find('ABC-1').stateReason === 'ticket' && find('ABC-1').stateNote === 'Cambio a ABC-9')

const rows = [
  { id: 1, ticketKey: 'X-1', state: 'active' as const, reason: null, note: null, otherTicket: null, startedAt: '2026-12-09T13:00:00.000Z', endedAt: '2026-12-09T14:00:00.000Z' },
  { id: 2, ticketKey: 'X-1', state: 'blocked' as const, reason: 'persona' as const, note: 'BD', otherTicket: null, startedAt: '2026-12-09T14:00:00.000Z', endedAt: '2026-12-09T14:30:00.000Z' },
  { id: 3, ticketKey: 'X-1', state: 'active' as const, reason: null, note: null, otherTicket: null, startedAt: '2026-12-09T14:30:00.000Z', endedAt: null },
]
const timeline = buildTimeline(rows, '2026-12-09T15:00:00.000Z')
check('9 suma activo y bloqueado', timeline.activeSeconds === 5400 && timeline.blockedSeconds === 1800 && timeline.byReason[0]?.reason === 'persona', JSON.stringify(timeline.byReason))
const clock = blockClock({ Uno: { status: 'done', startedAt: '2026-12-09T13:30:00.000Z', doneAt: '2026-12-09T15:00:00.000Z' }, Dos: { status: 'pending' } }, rows, '2026-12-09T16:00:00.000Z')
check('10 el reloj del bloque descuenta el bloqueo', clock.Uno === 3600 && clock.Dos === undefined, JSON.stringify(clock))

console.log(`\n${passed} ok, ${failures.length} fallas`)
if (failures.length) {
  console.log(failures.join('\n'))
  process.exit(1)
}
process.exit(0)
