#!/usr/bin/env node
import { appendFileSync } from 'node:fs'

const args = process.argv.slice(2)
if (process.env.FAKE_GH_LOG) appendFileSync(process.env.FAKE_GH_LOG, `${JSON.stringify(args)}\n`)
if (args[0] === 'pr' && args[1] === 'list' && args.includes('number,statusCheckRollup')) process.stdout.write(process.env.FAKE_GH_CHECKS ?? '[]')
else if (args[0] === 'pr' && args[1] === 'list') process.stdout.write('[]\n')
else if (args[0] === 'pr' && args[1] === 'create') process.stdout.write('https://github.com/o/r/pull/77\n')
else process.exit(1)
