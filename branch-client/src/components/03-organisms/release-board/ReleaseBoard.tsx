import { useState } from 'react'
import type { AgentsOverview, ApprovalStage, MessageTemplate, ReleaseApproval } from '../../../types/agents.ts'
import { fillTemplate, greeting } from '../../../utils/agents.ts'
import { formatLongDate } from '../../../utils/formatDate.ts'
import { Button } from '../../01-atoms/button/Button.tsx'
import { Input } from '../../01-atoms/input/Input.tsx'
import './release-board.scss'

interface ReleaseBoardProps {
  overview: AgentsOverview
  onAdd: (ticketKey: string, summary: string, repositoryId?: number) => Promise<boolean>
  onStage: (ticketKey: string, stage: ApprovalStage) => void
  onRemove: (ticketKey: string) => void
}

const COLUMNS: Array<{ stage: ApprovalStage; title: string; empty: string }> = [
  { stage: 'awaiting_client', title: 'En Staging, esperando al cliente', empty: 'Nada pendiente de aprobación.' },
  { stage: 'approved_for_prod', title: 'Aprobados: listos para producción', empty: 'Aún no hay aprobados.' },
  { stage: 'blocked', title: 'Completados en Staging, bloqueados para despliegue', empty: 'Nada bloqueado.' },
]

export function ReleaseBoard({ overview, onAdd, onStage, onRemove }: ReleaseBoardProps) {
  const [ticketKey, setTicketKey] = useState('')
  const [summary, setSummary] = useState('')
  const [repositoryId, setRepositoryId] = useState('')
  const [copied, setCopied] = useState<string>()
  const template = overview.templates.find((item: MessageTemplate) => item.stage === 'prod_approval')

  const copyRequest = async (item: ReleaseApproval) => {
    if (!template) return
    const text = fillTemplate(template.body, { saludo: greeting(), ticket: item.ticketKey })
    await navigator.clipboard.writeText(text)
    setCopied(item.ticketKey)
  }

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (await onAdd(ticketKey.trim(), summary.trim(), repositoryId ? Number(repositoryId) : undefined)) {
      setTicketKey('')
      setSummary('')
    }
  }

  return (
    <section className="release-board" aria-label="Aprobaciones para producción">
      <div className="release-board__columns">
        {COLUMNS.map((column) => {
          const items = overview.approvals.filter((item) => item.stage === column.stage)
          return (
            <div key={column.stage} className="release-board__column">
              <h3>{column.title} <span>{items.length}</span></h3>
              {items.length === 0 && <p className="release-board__empty">{column.empty}</p>}
              <ul>
                {items.map((item) => (
                  <li key={item.ticketKey} className="release-board__card">
                    <p><strong>{item.ticketKey}</strong> {item.summary}</p>
                    {item.note && <p className="release-board__note">{item.note}</p>}
                    <p className="release-board__meta">
                      {item.portal ?? 'sin portal'} · en Staging desde {formatLongDate(item.stagingAt)}
                      {item.approvedAt && ` · aprobado ${formatLongDate(item.approvedAt)}`}
                    </p>
                    <div className="release-board__actions">
                      {column.stage === 'blocked' ? null : column.stage === 'awaiting_client' ? (
                        <>
                          <Button variant="success" onClick={() => onStage(item.ticketKey, 'approved_for_prod')}>Cliente aprobó</Button>
                          <Button onClick={() => copyRequest(item)} disabled={!template}>
                            {copied === item.ticketKey ? 'Copiado' : 'Copiar solicitud'}
                          </Button>
                        </>
                      ) : (
                        <Button onClick={() => onStage(item.ticketKey, 'awaiting_client')}>Volver a espera</Button>
                      )}
                      <Button variant="ghost" onClick={() => onRemove(item.ticketKey)}>
                        {column.stage === 'approved_for_prod' ? 'Ya está en producción' : 'Quitar'}
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )
        })}
      </div>
      <form className="release-board__form" onSubmit={submit}>
        <Input aria-label="Ticket" placeholder="Ticket, ej. PSE-3240" value={ticketKey} onChange={(event) => setTicketKey(event.target.value)} required />
        <Input aria-label="Resumen" placeholder="Resumen del cambio en Staging" value={summary} onChange={(event) => setSummary(event.target.value)} required maxLength={300} />
        <select aria-label="Portal" value={repositoryId} onChange={(event) => setRepositoryId(event.target.value)}>
          <option value="">Sin portal</option>
          {overview.portals.map((portal) => <option key={portal.id} value={portal.id}>{portal.name}</option>)}
        </select>
        <Button type="submit" variant="success" disabled={!ticketKey.trim() || !summary.trim()}>Agregar a Staging</Button>
      </form>
    </section>
  )
}
