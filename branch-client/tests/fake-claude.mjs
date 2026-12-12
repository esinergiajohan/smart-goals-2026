#!/usr/bin/env node
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

const plan = JSON.parse(process.env.FAKE_PLAN ?? '{}')
if (plan.argvFile) writeFileSync(plan.argvFile, JSON.stringify(process.argv.slice(2)))
for (const { path, content } of plan.writes ?? []) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}
for (const path of plan.deletes ?? []) rmSync(path, { force: true })
const sessionId = process.argv[process.argv.indexOf('--session-id') + 1] ?? 'x'
for (const path of plan.edits ?? []) process.stdout.write(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: `${process.cwd()}/${path}` } }] } }) + '\n')
if (plan.tool) process.stdout.write(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: plan.tool } }] } }) + '\n')
const result = plan.error
  ? { type: 'result', is_error: true, result: plan.error, session_id: sessionId }
  : { type: 'result', is_error: false, result: 'ok', session_id: sessionId, structured_output: plan.output }
process.stdout.write(JSON.stringify(result) + '\n')
