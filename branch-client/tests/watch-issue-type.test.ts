import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openDatabase } from '../server/db/client.ts'
import { ticketWatch } from '../server/db/schema.ts'
import { createToderoRunner } from '../server/todero-runner.ts'

test('el Todero conserva el tipo de Jira y solo toma el tipo del padre para subtareas', async (t) => {
  const db = openDatabase(':memory:')
  t.after(() => db.$client.close())
  const fields = { summary: 'Prueba', status: { name: 'Esperando al cliente' }, updated: '2026-12-17T12:00:00Z' }
  const parent = (id: string) => ({ fields: { issuetype: { id } } })
  const issues = [
    { key: 'PSE-1', fields: { ...fields, issuetype: { id: '10101' }, parent: parent('10000') } },
    { key: 'PSE-2', fields: { ...fields, issuetype: { id: '10830', subtask: true }, parent: parent('10101') } },
    { key: 'PSE-3', fields },
    { key: 'PSE-4', fields: { ...fields, issuetype: { id: '10830', subtask: true }, parent: parent('10105') } },
    { key: 'PSE-5', fields: { ...fields, issuetype: { id: '10830', subtask: true } } },
  ]
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/search/jql')) {
      const requested = JSON.parse(String(init.body)).fields
      assert.ok(requested.includes('issuetype') && requested.includes('parent'))
      return Response.json({ issues })
    }
    if (url.endsWith('/myself')) return Response.json({ accountId: 'me' })
    if (url.endsWith('/sla')) return Response.json({ values: [] })
    return Response.json({ comments: [] })
  })
  const runner = createToderoRunner(db, {
    claudeBin: 'false', model: 'test', effort: 'low',
    jiraEnv: { JIRA_BASE_URL: 'https://jira.test', JIRA_EMAIL: 'a@b.test', JIRA_API_TOKEN: 'test' },
  })
  const types = () => db.select().from(ticketWatch).orderBy(ticketWatch.ticketKey).all().map((row) => [row.issueTypeId, row.parentIssueTypeId])
  await runner.sweep()
  assert.equal(runner.status().lastError, undefined)
  assert.deepEqual(types(), [['10101', null], ['10830', '10101'], [null, null], ['10830', '10105'], ['10830', null]])

  issues[1].fields = { ...fields, issuetype: { id: '10105' } }
  await runner.sweep()
  assert.deepEqual(types()[1], ['10105', null])
})
