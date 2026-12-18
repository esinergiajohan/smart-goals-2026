import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isClosedStatus, parseAudit } from '../server/watch-audit.ts'

const mine = (text: string, created = '2026-12-17T17:53:00.000-0500') => ({ mine: true, created, text })

test('reconoce las cuatro frases de auditoría', () => {
  assert.deepEqual(parseAudit([mine('Auditado 17-12-2026 y esperando paso a prod\n@Johan Manuel Riascos Hernandez')]), { state: 'awaiting_prod', date: '2026-12-17' })
  assert.deepEqual(parseAudit([mine('Auditado 17-12-2026 y  completado en prod')]), { state: 'done_prod', date: '2026-12-17' })
  assert.deepEqual(parseAudit([mine('Auditado 17-12-2026 ya no aplica')]), { state: 'not_applicable', date: '2026-12-17' })
  assert.deepEqual(parseAudit([mine('Auditado 17-12-2026 bloqueado')]), { state: 'blocked', date: '2026-12-17' })
})

test('usa el comentario de auditoría más reciente y solo los propios', () => {
  const result = parseAudit([
    mine('Auditado 10-12-2026 bloqueado', '2026-12-10T10:00:00.000-0500'),
    { mine: false, created: '2026-12-18T10:00:00.000-0500', text: 'Auditado 18-12-2026 ya no aplica' },
    mine('Auditado 17-12-2026 y esperando paso a prod', '2026-12-17T10:00:00.000-0500'),
  ])
  assert.deepEqual(result, { state: 'awaiting_prod', date: '2026-12-17' })
})

test('sin comentario de auditoría reconocible queda sin clasificar', () => {
  assert.equal(parseAudit([mine('Se entregó en Staging.'), mine('Auditado 17-12-2026 algo distinto')]), null)
})

test('detecta estados cerrados de Jira', () => {
  assert.equal(isClosedStatus('Listo'), true)
  assert.equal(isClosedStatus('Completado'), true)
  assert.equal(isClosedStatus('Listo para pruebas'), false)
  assert.equal(isClosedStatus('Por Validar'), false)
})
