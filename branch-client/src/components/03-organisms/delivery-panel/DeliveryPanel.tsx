import { useState } from 'react'
import type { Delivery, DeliveryPlan, DeliveryStage } from '../../../types/delivery.ts'
import { Button } from '../../01-atoms/button/Button.tsx'
import { Input } from '../../01-atoms/input/Input.tsx'
import './delivery-panel.scss'

const STAGE_LABEL: Record<DeliveryStage, string> = {
  planned: 'Vista previa de la entrega',
  reviewing: 'pr-review en curso',
  review_failed: 'pr-review no aprobó',
  ready: 'pr-review aprobó: falta crear la -dev y la -stg',
  promoted: 'Entregada',
  partial: 'Entregada en parte',
}

const commands = (plan: DeliveryPlan) => {
  const test = plan.targets.find((target) => target.role === 'test')
  return [
    ...(plan.files.length ? [`git add -- ${plan.files.join(' ')}`, 'git commit -F <mensaje de arriba>'] : []),
    ...(plan.canPush ? [`git push origin refs/heads/${plan.workBranch}:refs/heads/${plan.workBranch}`] : []),
    ...(test ? [`${test.branch} ← cherry-pick de los commits del ticket sobre ${test.start} (solo local)`] : []),
    `pr-review de ${plan.ticketKey} sobre ${test?.branch ?? '-test'}`,
  ]
}

function PlannedDelivery({ plan, onPlan, onConfirm }: { plan: DeliveryPlan; onPlan: () => void; onConfirm: (hash: string, message: string) => void }) {
  const [message, setMessage] = useState(plan.message)

  return (
    <>
      <p className="delivery-panel__meta">
        {plan.portal} · <code>{plan.workBranch}</code> · {plan.hosting}
      </p>
      {plan.files.length > 0 ? (
        <>
          <p className="delivery-panel__label">Entra en el commit</p>
          <ul className="delivery-panel__list">{plan.files.map((file) => <li key={file}><code>{file}</code></li>)}</ul>
          <label className="delivery-panel__label" htmlFor={`delivery-message-${plan.taskId}`}>Mensaje del commit</label>
          <Input id={`delivery-message-${plan.taskId}`} value={message} maxLength={120} onChange={(event) => setMessage(event.target.value)} />
        </>
      ) : (
        <p className="delivery-panel__meta">No hay cambios sin commit: se entregan los commits que ya tiene la rama.</p>
      )}
      {plan.commits.length > 0 && (
        <>
          <p className="delivery-panel__label">Commits que ya tiene la rama</p>
          <ul className="delivery-panel__list">{plan.commits.map((commit) => <li key={commit}><code>{commit}</code></li>)}</ul>
        </>
      )}
      <p className="delivery-panel__label">Ramas</p>
      <ul className="delivery-panel__list">
        {plan.targets.map((target) => (
          <li key={target.role} className={target.ok ? undefined : 'delivery-panel__problem'}>
            <code>{target.branch}</code> → {target.destination}: {target.outcome}
            {target.role !== 'test' && !target.push && ' · sin push'}
            {target.ci && <span className="delivery-panel__warning"> · CI: {target.ci}</span>}
          </li>
        ))}
      </ul>
      <p className="delivery-panel__meta">Despliegue (predicción por archivos): {plan.deploy.join(' · ')}</p>
      {plan.blockers.length > 0 && (
        <ul className="delivery-panel__list delivery-panel__problem" role="alert">{plan.blockers.map((item) => <li key={item}>{item}</li>)}</ul>
      )}
      {plan.warnings.length > 0 && <ul className="delivery-panel__list delivery-panel__warning">{plan.warnings.map((item) => <li key={item}>{item}</li>)}</ul>}
      <p className="delivery-panel__label">Al confirmar ejecuto exactamente esto</p>
      <pre className="delivery-panel__commands">{commands(plan).join('\n')}</pre>
      <div className="delivery-panel__actions">
        <Button variant="success" disabled={plan.blockers.length > 0 || (plan.files.length > 0 && !message.trim())} onClick={() => onConfirm(plan.hash, message.trim() || plan.message)}>
          Confirmar
        </Button>
        <Button variant="ghost" onClick={onPlan}>Revisar de nuevo</Button>
      </div>
    </>
  )
}

interface DeliveryPanelProps {
  delivery?: Delivery
  onPlan: () => void
  onConfirm: (hash: string, message: string) => void
  onPromote: () => void
}

export function DeliveryPanel({ delivery, onPlan, onConfirm, onPromote }: DeliveryPanelProps) {
  const plan = delivery?.plan

  if (!delivery || !plan) {
    return (
      <div className="delivery-panel">
        <Button variant="ghost" onClick={onPlan}>Entregar</Button>
      </div>
    )
  }

  return (
    <div className="delivery-panel">
      <p className="delivery-panel__stage">{STAGE_LABEL[delivery.stage]}</p>
      {delivery.note && <p className="delivery-panel__note">{delivery.note}</p>}

      {delivery.stage === 'planned' && <PlannedDelivery key={plan.hash} plan={plan} onPlan={onPlan} onConfirm={onConfirm} />}

      {delivery.stage === 'ready' && (
        <div className="delivery-panel__actions">
          <Button variant="success" onClick={onPromote}>Crear -dev/-stg y PR</Button>
        </div>
      )}

      {delivery.pulls.length > 0 && (
        <ul className="delivery-panel__list">
          {delivery.pulls.map((pull) => (
            <li key={pull.url}><a href={pull.url} target="_blank" rel="noreferrer">PR #{pull.number}</a> ({pull.role === 'dev' ? 'DEV' : 'STAGING'}{pull.created ? '' : ', ya estaba abierto'})</li>
          ))}
        </ul>
      )}

      {['review_failed', 'promoted', 'partial'].includes(delivery.stage) && (
        <div className="delivery-panel__actions">
          <Button variant="ghost" onClick={onPlan}>Preparar de nuevo</Button>
        </div>
      )}
    </div>
  )
}
