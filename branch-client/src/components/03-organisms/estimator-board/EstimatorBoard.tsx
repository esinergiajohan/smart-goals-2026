import { useState } from 'react'
import type { BlockStatus, EstimateComparison, EstimateState, EstimatorStatus, StateReason, TicketEstimate } from '../../../types/agents.ts'
import { Button } from '../../01-atoms/button/Button.tsx'
import { Input } from '../../01-atoms/input/Input.tsx'
import { ConfirmDialog } from '../../02-molecules/confirm-dialog/ConfirmDialog.tsx'
import './estimator-board.scss'

const JIRA_BROWSE = 'https://esinergia.atlassian.net/browse/'

interface EstimatorBoardProps {
  estimates: TicketEstimate[]
  status: EstimatorStatus
  onSync: () => void
  onCompare: (ticketKey: string) => void
  onPublish: (ticketKey: string) => void
  onBlock: (ticketKey: string, block: string, status: BlockStatus) => void
  onState: (ticketKey: string, state: EstimateState, note?: string, reason?: StateReason, otherTicket?: string) => Promise<boolean>
  onEstimate: (ticketKey: string, repositoryId: number) => Promise<boolean>
  portals: Array<{ id: number; name: string }>
}

const STATE_LABEL: Record<EstimateState, string> = { active: 'Activo', paused: 'En pausa', blocked: 'Bloqueado' }
const BLOCK_LABEL: Record<BlockStatus, string> = { pending: 'Pendiente', in_progress: 'En ejecución', done: 'Terminado' }
const REASON_LABEL: Record<StateReason, string> = { persona: 'Esperando a otra persona', accesos: 'Accesos o ambiente', ticket: 'Cambio a otro ticket', otro: 'Otro motivo' }

function BlockProgressList({ estimate, onBlock }: { estimate: TicketEstimate; onBlock: EstimatorBoardProps['onBlock'] }) {
  const actualByBlock = new Map((estimate.comparison?.blocks ?? []).map((block) => [block.block, block.actual]))
  const statusOf = (name: string): BlockStatus => estimate.blockStatus[name]?.status ?? 'pending'
  const running = estimate.breakdown.filter((block) => statusOf(block.block) === 'in_progress')
  const current = running.sort((a, b) => (estimate.blockStatus[b.block]?.startedAt ?? '').localeCompare(estimate.blockStatus[a.block]?.startedAt ?? ''))[0]
  const done = estimate.breakdown.filter((block) => statusOf(block.block) === 'done').length
  const outside = actualByBlock.get('Fuera del desglose')

  return (
    <div className="estimator-board__blocks">
      <p className="estimator-board__meta">
        {done}/{estimate.breakdown.length} bloques terminados{current ? <> · ahora: <strong>{current.block}</strong></> : ''}
        {estimate.comparedAt ? ` · horas por bloque según Tempo al ${new Date(estimate.comparedAt).toLocaleString('es-CO')}` : ' · las horas por bloque aparecen cuando haya registros en Tempo'}
      </p>
      <ol>
        {estimate.breakdown.map((block) => {
          const status = statusOf(block.block)
          const actual = actualByBlock.get(block.block) ?? 0
          const ratio = block.hours ? actual / block.hours : 0
          return (
            <li key={block.block} className={`estimator-board__block estimator-board__block--${status}${block === current ? ' estimator-board__block--current' : ''}`}>
              <div className="estimator-board__block-head">
                <span>{block.block}</span>
                <span className={`estimator-board__chip estimator-board__chip--${status}`}>{block === current ? 'Ahora' : BLOCK_LABEL[status]}</span>
              </div>
              <div
                className={`estimator-board__meter${ratio > 1 ? ' estimator-board__meter--over' : ''}`}
                role="progressbar"
                aria-label={`Horas de ${block.block}`}
                aria-valuemin={0}
                aria-valuemax={block.hours}
                aria-valuenow={Math.min(actual, block.hours)}
                aria-valuetext={`${hours(actual)} de ${hours(block.hours)}`}
              >
                <span style={{ width: `${Math.min(100, Math.round(ratio * 100))}%` }} />
              </div>
              <div className="estimator-board__block-foot">
                <small>{hours(actual)} de {hours(block.hours)}{ratio > 1 ? ` · se pasó ${hours(actual - block.hours)}` : ''}{estimate.blockClock[block.block] === undefined ? '' : ` · reloj ${hours(estimate.blockClock[block.block] / 3600)}`}</small>
                <span>
                  {status !== 'in_progress' && status !== 'done' && <button type="button" onClick={() => onBlock(estimate.ticketKey, block.block, 'in_progress')}>Empezar</button>}
                  {status === 'in_progress' && <button type="button" onClick={() => onBlock(estimate.ticketKey, block.block, 'done')}>Terminar</button>}
                  {status !== 'pending' && <button type="button" onClick={() => onBlock(estimate.ticketKey, block.block, status === 'done' ? 'in_progress' : 'pending')}>{status === 'done' ? 'Reabrir' : 'Deshacer'}</button>}
                </span>
              </div>
            </li>
          )
        })}
      </ol>
      {outside !== undefined && outside > 0 && <p className="estimator-board__meta">Fuera del desglose: {hours(outside)} (alcance nuevo, retrabajo o esperas).</p>}
    </div>
  )
}

function StateControl({ estimate, onState }: { estimate: TicketEstimate; onState: EstimatorBoardProps['onState'] }) {
  const [state, setState] = useState<EstimateState>(estimate.state)
  const [note, setNote] = useState(estimate.stateNote ?? '')
  const [reason, setReason] = useState<StateReason>(estimate.stateReason ?? 'persona')
  const current = estimate.timeline.history.at(-1)
  const [other, setOther] = useState(current?.otherTicket ?? '')
  const dirty =
    state !== estimate.state ||
    (state !== 'active' && (note !== (estimate.stateNote ?? '') || reason !== (estimate.stateReason ?? 'persona') || other !== (current?.otherTicket ?? '')))
  return (
    <form
      className="estimator-board__state"
      onSubmit={(event) => {
        event.preventDefault()
        if (state === 'active') void onState(estimate.ticketKey, state)
        else void onState(estimate.ticketKey, state, note || undefined, reason, reason === 'ticket' ? other : undefined)
      }}
    >
      <label>
        <span>Estado</span>
        <select value={state} onChange={(event) => setState(event.target.value as EstimateState)}>
          {(Object.keys(STATE_LABEL) as EstimateState[]).map((item) => <option key={item} value={item}>{STATE_LABEL[item]}</option>)}
        </select>
      </label>
      {state !== 'active' && (
        <label>
          <span>Por qué</span>
          <select value={reason} onChange={(event) => setReason(event.target.value as StateReason)}>
            {(Object.keys(REASON_LABEL) as StateReason[]).map((item) => <option key={item} value={item}>{REASON_LABEL[item]}</option>)}
          </select>
        </label>
      )}
      {state !== 'active' && reason === 'ticket' && <Input aria-label="Ticket al que cambiaste" placeholder="PSE-3300" value={other} onChange={(event) => setOther(event.target.value.toUpperCase())} required maxLength={40} />}
      {state !== 'active' && <Input aria-label="Motivo" placeholder={state === 'paused' ? 'Motivo (p. ej. prioridad a PSE-3300)' : 'Qué lo bloquea y quién lo resuelve'} value={note} onChange={(event) => setNote(event.target.value)} required={reason !== 'ticket'} maxLength={300} />}
      {dirty && <Button type="submit">Guardar</Button>}
    </form>
  )
}

function EstimateForm({ status, portals, onEstimate }: { status: EstimatorStatus; portals: EstimatorBoardProps['portals']; onEstimate: EstimatorBoardProps['onEstimate'] }) {
  const [key, setKey] = useState('')
  const [portal, setPortal] = useState<number | undefined>(portals[0]?.id)
  return (
    <div className="estimator-board__new">
      <form
        onSubmit={async (event) => {
          event.preventDefault()
          if (portal && (await onEstimate(key, portal))) setKey('')
        }}
      >
        <Input aria-label="Clave o enlace del ticket" placeholder="Ticket a estimar (PSE-3300 o enlace)" value={key} onChange={(event) => setKey(event.target.value.match(/[A-Z][A-Z0-9_]+-\d+/i)?.[0].toUpperCase() ?? event.target.value)} required />
        <label>
          <span>Portal</span>
          <select value={portal} onChange={(event) => setPortal(Number(event.target.value))}>
            {portals.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <Button type="submit" variant="success" disabled={!key || !portal}>Estimar</Button>
      </form>
      <p className="estimator-board__meta">Estimator revisa el código sin modificarlo, publica la nota interna en el ticket y registra la estimación aquí. Puede tardar varios minutos.</p>
      {status.estimating.map((item) => <p key={item.ticketKey} className="estimator-board__meta" aria-live="polite">Estimando {item.ticketKey}{item.portal ? ` en ${item.portal}` : ''} desde {new Date(item.startedAt).toLocaleTimeString('es-CO')}…</p>)}
      {status.estimateErrors.map((item) => <p key={item.ticketKey} className="estimator-board__error" role="alert">{item.ticketKey}: {item.error}</p>)}
    </div>
  )
}

function ComparisonTable({ comparison }: { comparison: EstimateComparison }) {
  return (
    <div className="estimator-board__comparison">
      <p>{comparison.summary}</p>
      <table>
        <thead>
          <tr><th scope="col">Bloque</th><th scope="col">Estimado</th><th scope="col">Ejecutado</th><th scope="col">Observación</th></tr>
        </thead>
        <tbody>
          {comparison.blocks.map((block) => (
            <tr key={block.block} className={block.actual > block.estimated * 1.25 ? 'estimator-board__row--over' : undefined}>
              <th scope="row">{block.block}</th>
              <td>{hours(block.estimated)}</td>
              <td>{hours(block.actual)}</td>
              <td>{block.note}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr><th scope="row">Total</th><td>{hours(comparison.totalEstimated)}</td><td>{hours(comparison.totalActual)}</td><td>{comparison.worklogs} registros de Tempo</td></tr>
        </tfoot>
      </table>
      {comparison.causes.length > 0 && (
        <>
          <h4>Causas de la desviación</h4>
          <ul>{comparison.causes.map((item) => <li key={item}>{item}</li>)}</ul>
        </>
      )}
      {comparison.lessons.length > 0 && (
        <>
          <h4>Aprendizajes para próximas estimaciones</h4>
          <ul>{comparison.lessons.map((item) => <li key={item}>{item}</li>)}</ul>
        </>
      )}
    </div>
  )
}

const hours = (value: number) => `${value.toLocaleString('es-CO', { maximumFractionDigits: 2 })} h`

const verdict = (estimate: TicketEstimate) => {
  if (estimate.actualHours === undefined) return { label: 'Sin horas en Tempo', tone: 'idle' }
  if (!estimate.done) {
    return estimate.actualHours > estimate.high ? { label: 'En curso, ya pasó el rango', tone: 'over' } : { label: 'En curso', tone: 'idle' }
  }
  if (estimate.actualHours >= estimate.low && estimate.actualHours <= estimate.high) return { label: 'Dentro del rango', tone: 'ok' }
  return estimate.actualHours > estimate.high ? { label: 'Por encima del rango', tone: 'over' } : { label: 'Por debajo del rango', tone: 'under' }
}

export function EstimatorBoard({ estimates, status, onSync, onCompare, onPublish, onBlock, onState, onEstimate, portals }: EstimatorBoardProps) {
  const [publishing, setPublishing] = useState<TicketEstimate>()
  const closed = estimates.filter((item) => item.done && item.actualHours !== undefined)
  const inRange = closed.filter((item) => verdict(item).tone === 'ok').length
  const meanAbs = closed.length ? Math.round(closed.reduce((sum, item) => sum + Math.abs(item.deviationPct ?? 0), 0) / closed.length) : undefined
  const backend = closed.filter((item) => item.includesBackend)
  const backendAbs = backend.length ? Math.round(backend.reduce((sum, item) => sum + Math.abs(item.deviationPct ?? 0), 0) / backend.length) : undefined

  return (
    <section className="estimator-board" aria-label="Estimaciones de tickets">
      <div className="estimator-board__bar">
        <Button onClick={onSync} disabled={status.running}>{status.running ? 'Leyendo Tempo…' : 'Actualizar horas reales'}</Button>
        <span className="estimator-board__status">
          {status.lastSyncAt ? `Tempo leído el ${new Date(status.lastSyncAt).toLocaleString('es-CO')}` : 'Tempo aún no se ha leído'} · se actualiza solo cada 3 h
        </span>
        {status.lastError && <span className="estimator-board__error" role="alert">{status.lastError}</span>}
      </div>

      <EstimateForm status={status} portals={portals} onEstimate={onEstimate} />

      <dl className="estimator-board__summary">
        <div><dt>Estimados</dt><dd>{estimates.length}</dd></div>
        <div><dt>Cerrados con horas</dt><dd>{closed.length}</dd></div>
        <div><dt>Dentro del rango</dt><dd>{closed.length ? `${inRange}/${closed.length}` : '—'}</dd></div>
        <div><dt>Desviación media</dt><dd>{meanAbs === undefined ? '—' : `${meanAbs} %`}</dd></div>
        <div><dt>Desviación con backend</dt><dd>{backendAbs === undefined ? '—' : `${backendAbs} %`}</dd></div>
      </dl>

      {estimates.length === 0 && (
        <p className="estimator-board__status">Aún no hay estimaciones. El orquestador estima cada ticket nuevo antes de implementarlo y lo registra aquí con «bm estimate».</p>
      )}

      <ul className="estimator-board__list">
        {estimates.map((estimate) => {
          const result = verdict(estimate)
          return (
            <li key={estimate.ticketKey} className={`estimator-board__item estimator-board__item--${estimate.state}`}>
              <header>
                <a href={`${JIRA_BROWSE}${estimate.ticketKey}`} target="_blank" rel="noreferrer">{estimate.ticketKey}</a>
                <span>
                  {estimate.state !== 'active' && <span className={`estimator-board__chip estimator-board__chip--${estimate.state}`}>{STATE_LABEL[estimate.state]}</span>}
                  <span className={`estimator-board__verdict estimator-board__verdict--${result.tone}`}>{result.label}</span>
                </span>
              </header>
              {estimate.state !== 'active' && estimate.stateNote && (
                <p className="estimator-board__paused">{STATE_LABEL[estimate.state]} desde {estimate.stateSince ? new Date(estimate.stateSince).toLocaleString('es-CO') : '—'}{estimate.stateReason ? ` · ${REASON_LABEL[estimate.stateReason]}` : ''}: {estimate.stateNote}</p>
              )}
              {estimate.summary && <p className="estimator-board__title">{estimate.summary}</p>}
              <dl className="estimator-board__numbers">
                <div><dt>Estimado</dt><dd>{hours(estimate.hours)} <small>({hours(estimate.low)}–{hours(estimate.high)})</small></dd></div>
                <div><dt>Real (Tempo)</dt><dd>{estimate.actualHours === undefined ? '—' : hours(estimate.actualHours)}</dd></div>
                <div><dt>Reloj</dt><dd>{Object.keys(estimate.blockClock).length ? hours(Object.values(estimate.blockClock).reduce((sum, value) => sum + value, 0) / 3600) : '—'}</dd></div>
                <div><dt>En espera</dt><dd title={estimate.timeline.byReason.map((item) => `${STATE_LABEL[item.state]} · ${REASON_LABEL[item.reason]}: ${hours(item.seconds / 3600)}`).join('\n')}>{hours((estimate.timeline.pausedSeconds + estimate.timeline.blockedSeconds) / 3600)}</dd></div>
                <div>
                  <dt>{estimate.done ? 'Desviación' : 'Consumido'}</dt>
                  <dd>
                    {estimate.done
                      ? estimate.deviationPct === undefined ? '—' : `${estimate.deviationPct > 0 ? '+' : ''}${estimate.deviationPct} %`
                      : estimate.actualHours === undefined || !estimate.hours ? '—' : `${Math.round((estimate.actualHours / estimate.hours) * 100)} %`}
                  </dd>
                </div>
              </dl>
              <p className="estimator-board__meta">
                {estimate.includesBackend ? 'Incluye backend' : 'Sin backend'} · {estimate.status ?? 'estado sin leer'}{estimate.done ? ' (cerrado)' : ''} · {new Date(estimate.estimatedAt).toLocaleDateString('es-CO')}
                {estimate.commentUrl && <> · <a href={estimate.commentUrl} target="_blank" rel="noreferrer">nota en Jira</a></>}
              </p>
              {estimate.blockers.length > 0 && (
                <details>
                  <summary>Bloqueantes ({estimate.blockers.length})</summary>
                  <ul>{estimate.blockers.map((blocker) => <li key={blocker.what}><strong>{blocker.dependsOn}:</strong> {blocker.what}</li>)}</ul>
                </details>
              )}
              {estimate.breakdown.length > 0 && <BlockProgressList estimate={estimate} onBlock={onBlock} />}
              <StateControl key={`${estimate.state}-${estimate.stateSince ?? ''}`} estimate={estimate} onState={onState} />
              <div className="estimator-board__actions">
                <Button onClick={() => onCompare(estimate.ticketKey)} disabled={estimate.comparing}>
                  {estimate.comparing ? 'Comparando…' : estimate.comparison ? 'Volver a comparar' : 'Comparar ejecución vs estimación'}
                </Button>
                {estimate.comparison && (
                  <Button variant="ghost" onClick={() => setPublishing(estimate)}>
                    {estimate.comparison.commentUrl ? 'Actualizar nota en Jira' : 'Publicar comparación en Jira'}
                  </Button>
                )}
              </div>
              {!estimate.done && !estimate.comparison && <p className="estimator-board__meta">Pensado para cuando todo acabe; antes del cierre sale como comparación parcial.</p>}
              {estimate.compareError && <p className="estimator-board__error" role="alert">{estimate.compareError}</p>}
              {estimate.comparison && (
                <details open={!estimate.comparison.partial}>
                  <summary>
                    Ejecución vs estimación{estimate.comparison.partial ? ' (parcial)' : ''}
                    {estimate.comparedAt && ` · ${new Date(estimate.comparedAt).toLocaleString('es-CO')}`}
                    {estimate.comparison.commentUrl && <> · <a href={estimate.comparison.commentUrl} target="_blank" rel="noreferrer">nota en Jira</a></>}
                  </summary>
                  <ComparisonTable comparison={estimate.comparison} />
                </details>
              )}
            </li>
          )
        })}
      </ul>

      <ConfirmDialog
        open={publishing !== undefined}
        title={`Publicar la comparación en ${publishing?.ticketKey ?? ''}`}
        confirmLabel={publishing?.comparison?.commentUrl ? 'Actualizar nota interna' : 'Publicar nota interna'}
        onConfirm={() => {
          if (publishing) onPublish(publishing.ticketKey)
          setPublishing(undefined)
        }}
        onCancel={() => setPublishing(undefined)}
      >
        Se publica como nota interna (no la ve el cliente) con la tabla de bloques, las causas y los aprendizajes.
        {publishing?.comparison?.commentUrl ? ' Reemplaza la nota de comparación que ya publicaste.' : ''}
      </ConfirmDialog>
    </section>
  )
}
