import { eq } from 'drizzle-orm'
import type { Db } from './db/client.ts'
import { agentMessages, ingestState } from './db/schema.ts'

const LIMIT_TEXT = /hit your .*limit|usage limit|rate limit/i
const NOT_LOGGED_IN = /not logged in|please run \/login|invalid api key|oauth token/i
const RESET_AT = /resets\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i
const BOGOTA_OFFSET_HOURS = 5
const FALLBACK_MINUTES = 30
const LIMIT_KEY = 'usageLimitUntil'
const AUTH_KEY = 'authAlertAt'

export const isUsageLimit = (text: string) => LIMIT_TEXT.test(text)
export const isNotLoggedIn = (text: string) => NOT_LOGGED_IN.test(text)

export const parseLimitReset = (text: string, now = new Date()) => {
  const match = text.match(RESET_AT)
  if (!match) return new Date(now.getTime() + FALLBACK_MINUTES * 60_000)
  let hours = Number(match[1]) % 12
  if (match[3].toLowerCase() === 'pm') hours += 12
  const reset = new Date(now)
  reset.setUTCHours(hours + BOGOTA_OFFSET_HOURS, Number(match[2] ?? 0), 0, 0)
  while (reset.getTime() <= now.getTime()) reset.setUTCDate(reset.getUTCDate() + 1)
  return reset
}

const getState = (db: Db, key: string) => db.select().from(ingestState).where(eq(ingestState.key, key)).get()?.value
const setState = (db: Db, key: string, value: string) =>
  db.insert(ingestState).values({ key, value }).onConflictDoUpdate({ target: ingestState.key, set: { value } }).run()

const notify = (db: Db, body: string) =>
  db.insert(agentMessages).values({ role: 'agent', kind: 'handoff', body, createdAt: new Date().toISOString() }).run()

export const usageLimitUntil = (db: Db, now = new Date()) => {
  const value = getState(db, LIMIT_KEY)
  const until = value ? new Date(value) : null
  return until && until.getTime() > now.getTime() ? until : null
}

export const recordUsageLimit = (db: Db, text: string, now = new Date()) => {
  const until = parseLimitReset(text, now)
  const already = usageLimitUntil(db, now)
  setState(db, LIMIT_KEY, until.toISOString())
  if (!already) {
    const local = until.toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Bogota' })
    notify(db, `Se acabó el límite de uso de Claude. Pauso agentes, Slack y Todero hasta las ${local}; las tareas cortadas vuelven a la cola y retoman solas, revisando antes lo que hayas hecho a mano.`)
  }
  return until
}

export const recordAuthFailure = (db: Db, source: string, text: string, now = new Date()) => {
  const last = getState(db, AUTH_KEY)
  if (last && now.getTime() - Date.parse(last) < 60 * 60_000) return
  setState(db, AUTH_KEY, now.toISOString())
  notify(
    db,
    `${source}: Claude responde «${text.slice(0, 80)}». Mientras no tenga sesión no leo Slack ni Jira ni arranco agentes. Suele pasar cuando el servidor corre como servicio del sistema (sin acceso al llavero) o si cerraste sesión en ~/.claude-work.`,
  )
}
