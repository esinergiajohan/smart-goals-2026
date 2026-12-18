import type { AuditState } from '../src/types/agents.ts'

const AUDIT_LINE = /^\s*auditado\s+(\d{1,2})[-/](\d{1,2})[-/](\d{4})\b\s*(.*)$/i

const PHRASES: Array<[RegExp, AuditState]> = [
  [/esperando\s+(el\s+)?paso\s+a\s+prod/, 'awaiting_prod'],
  [/completado\s+en\s+prod/, 'done_prod'],
  [/no\s+aplica/, 'not_applicable'],
  [/bloquead[oa]/, 'blocked'],
]

export const parseAudit = (comments: Array<{ mine: boolean; created: string; text: string }>) => {
  const newestFirst = [...comments].sort((a, b) => Date.parse(b.created) - Date.parse(a.created))
  for (const comment of newestFirst) {
    if (!comment.mine) continue
    const match = comment.text.split('\n')[0]?.match(AUDIT_LINE)
    if (!match) continue
    const phrase = match[4].toLowerCase().replace(/\s+/g, ' ')
    const found = PHRASES.find(([pattern]) => pattern.test(phrase))
    if (!found) continue
    const [, day, month, year] = match
    return { state: found[1], date: `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}` }
  }
  return null
}

export const isClosedStatus = (status: string) => /^(listo|completado|cerrado|resuelto|done|closed|resolved)$/i.test(status.trim())
