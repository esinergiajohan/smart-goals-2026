import { useState } from 'react'
import type { AgentsOverview, IntakeItem, PortalTicketConfig, TicketConfigOptions } from '../../../types/agents.ts'
import { fillTemplate, greeting } from '../../../utils/agents.ts'
import { Button } from '../../01-atoms/button/Button.tsx'
import { Input } from '../../01-atoms/input/Input.tsx'
import './ticket-intake.scss'

const JIRA_BROWSE = 'https://esinergia.atlassian.net/browse/'
const SOURCE = { jira: 'Jira', slack: 'Slack', manual: 'Pegado', demo: 'Demo' } as const

interface TicketIntakeProps {
  overview: AgentsOverview
  onApply: (ticketKey: string, repositoryId: number | undefined, respond: boolean, responseText?: string) => Promise<boolean>
  onDismiss: (ticketKey: string) => void
  onSaveConfig: (config: Omit<PortalTicketConfig, 'portal'>) => Promise<boolean>
  loadOptions: () => Promise<TicketConfigOptions>
}

function IntakeCard({ item, overview, draft, onApply, onDismiss }: { item: IntakeItem; overview: AgentsOverview; draft: string } & Pick<TicketIntakeProps, 'onApply' | 'onDismiss'>) {
  const [repositoryId, setRepositoryId] = useState(item.repositoryId ? String(item.repositoryId) : '')
  const [text, setText] = useState(draft)
  const [busy, setBusy] = useState(false)
  const config = overview.portalConfigs.find((entry) => entry.repositoryId === Number(repositoryId))
  const ready = !repositoryId || Boolean(config)

  const apply = async (respond: boolean) => {
    setBusy(true)
    await onApply(item.ticketKey, repositoryId ? Number(repositoryId) : undefined, respond, text)
    setBusy(false)
  }

  return (
    <li className="ticket-intake__card">
      <header>
        <p>
          <a href={`${JIRA_BROWSE}${item.ticketKey}`} target="_blank" rel="noreferrer">{item.ticketKey}</a> {item.summary}
        </p>
        <span className="ticket-intake__source">{SOURCE[item.source]}</span>
      </header>

      <label className="ticket-intake__field">
        <span>Portal</span>
        <select value={repositoryId} onChange={(event) => setRepositoryId(event.target.value)}>
          <option value="">Según Cliente (Aplicación) del ticket</option>
          {overview.portals.map((portal) => <option key={portal.id} value={portal.id}>{portal.name}</option>)}
        </select>
      </label>

      {repositoryId && !config && <p className="ticket-intake__warn">Este portal no tiene configuración de campos: complétala abajo.</p>}
      {config && (
        <dl className="ticket-intake__config">
          <dt>Cliente (Aplicación)</dt><dd>{config.application}</dd>
          <dt>Cliente (Cuenta)</dt><dd>{config.customerAccount}</dd>
          <dt>Account</dt><dd>{config.tempoAccountName}</dd>
          <dt>Estimación original</dt><dd>{config.estimate} (solo si está vacía)</dd>
          <dt>Persona asignada</dt><dd>Tú</dd>
        </dl>
      )}

      <label className="ticket-intake__field">
        <span>Primera respuesta al cliente (público)</span>
        <textarea rows={8} value={text} onChange={(event) => setText(event.target.value)} />
      </label>

      {item.error && <p className="ticket-intake__warn">{item.error}</p>}
      {item.report && <pre className="ticket-intake__report">{item.report}</pre>}

      <div className="ticket-intake__actions">
        <Button variant="success" disabled={!ready || busy || !text.trim()} onClick={() => apply(true)}>
          {busy ? 'Aplicando…' : 'Responder al cliente y configurar'}
        </Button>
        <Button disabled={!ready || busy} onClick={() => apply(false)}>Solo configurar</Button>
        <Button variant="ghost" disabled={busy} onClick={() => onDismiss(item.ticketKey)}>Descartar</Button>
      </div>
    </li>
  )
}

function ConfigEditor({ overview, onSave, loadOptions }: { overview: AgentsOverview } & Pick<TicketIntakeProps, 'loadOptions'> & { onSave: TicketIntakeProps['onSaveConfig'] }) {
  const [options, setOptions] = useState<TicketConfigOptions>()
  const [error, setError] = useState<string>()
  const [drafts, setDrafts] = useState<Record<number, Omit<PortalTicketConfig, 'portal'>>>({})

  const load = () => loadOptions().then(setOptions).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'No se pudo cargar'))
  const read = (repositoryId: number) =>
    drafts[repositoryId] ?? overview.portalConfigs.find((entry) => entry.repositoryId === repositoryId) ?? { repositoryId, application: '', customerAccount: '', tempoAccountId: 0, tempoAccountName: '', estimate: '2h' }
  const patch = (repositoryId: number, values: Partial<Omit<PortalTicketConfig, 'portal'>>) =>
    setDrafts((state) => ({ ...state, [repositoryId]: { ...read(repositoryId), ...values } }))

  return (
    <section className="ticket-intake__editor" aria-label="Configuración de campos por portal">
      <h3>Campos del ticket por portal</h3>
      <p className="ticket-intake__hint">Para tickets de soporte preventivo (PSE). Cargar las opciones lee los valores permitidos en Jira y las cuentas de Tempo.</p>
      {!options && <Button onClick={load}>Cargar opciones de Jira</Button>}
      {error && <p className="ticket-intake__warn">{error}</p>}
      {options && (
        <ul>
          {overview.portals.map((portal) => {
            const draft = read(portal.id)
            const configured = overview.portalConfigs.some((entry) => entry.repositoryId === portal.id)
            return (
              <li key={portal.id} className="ticket-intake__row">
                <strong>{portal.name}{!configured && ' · sin configurar'}</strong>
                <select aria-label={`Aplicación de ${portal.name}`} value={draft.application} onChange={(event) => patch(portal.id, { application: event.target.value })}>
                  <option value="">Cliente (Aplicación)…</option>
                  {options.applications.map((value) => <option key={value}>{value}</option>)}
                </select>
                <select aria-label={`Cuenta de ${portal.name}`} value={draft.customerAccount} onChange={(event) => patch(portal.id, { customerAccount: event.target.value })}>
                  <option value="">Cliente (Cuenta)…</option>
                  {options.customerAccounts.map((value) => <option key={value}>{value}</option>)}
                </select>
                <select aria-label={`Account de ${portal.name}`} value={draft.tempoAccountId || ''} onChange={(event) => {
                  const account = options.tempoAccounts.find((entry) => entry.id === Number(event.target.value))
                  if (account) patch(portal.id, { tempoAccountId: account.id, tempoAccountName: account.name })
                }}>
                  <option value="">Account (Tempo)…</option>
                  {options.tempoAccounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
                </select>
                <Input aria-label={`Estimación de ${portal.name}`} value={draft.estimate} onChange={(event) => patch(portal.id, { estimate: event.target.value })} />
                <Button variant="success" disabled={!draft.application || !draft.customerAccount || !draft.tempoAccountId} onClick={() => onSave(draft)}>Guardar</Button>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

export function TicketIntake({ overview, onApply, onDismiss, onSaveConfig, loadOptions }: TicketIntakeProps) {
  const pending = overview.intake.filter((item) => item.stage === 'pending')
  const done = overview.intake.filter((item) => item.stage === 'done').slice(0, 5)
  const template = overview.templates.find((item) => item.stage === 'first_response')
  const draft = template ? fillTemplate(template.body, { saludo: greeting() }) : ''

  return (
    <section className="ticket-intake" aria-label="Recepción de tickets">
      <p className="ticket-intake__hint">
        Portero recibe solo cada PSE nuevo: identifica el sitio por Cliente (Aplicación), asigna el Account, publica la respuesta genérica al cliente y lo pasa a En curso. Aquí quedan los que no pudo terminar, con el motivo.
      </p>
      {pending.length === 0 && <p className="ticket-intake__hint">No hay tickets por recibir.</p>}
      <ul className="ticket-intake__list">
        {pending.map((item) => <IntakeCard key={item.ticketKey} item={item} overview={overview} draft={draft} onApply={onApply} onDismiss={onDismiss} />)}
      </ul>
      {done.length > 0 && (
        <>
          <h3>Recibidos recientemente</h3>
          <ul className="ticket-intake__done">
            {done.map((item) => (
              <li key={item.ticketKey}>
                <a href={`${JIRA_BROWSE}${item.ticketKey}`} target="_blank" rel="noreferrer">{item.ticketKey}</a> · {item.portal ?? 'sin portal'} · campos verificados
                {item.responseUrl && <> · <a href={item.responseUrl} target="_blank" rel="noreferrer">ver respuesta</a></>}
              </li>
            ))}
          </ul>
        </>
      )}
      <ConfigEditor overview={overview} onSave={onSaveConfig} loadOptions={loadOptions} />
    </section>
  )
}
