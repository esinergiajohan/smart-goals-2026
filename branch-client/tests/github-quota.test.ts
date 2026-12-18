import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reserveSearches } from '../server/providers/github.ts'
import { RateLimitError } from '../server/providers/types.ts'

test('una card no gasta búsquedas si no le alcanza la cuota del minuto', async () => {
  await reserveSearches(20, false)
  await assert.rejects(reserveSearches(9, false), RateLimitError)
  await reserveSearches(8, false)
  await assert.rejects(reserveSearches(1, false), RateLimitError)
})
