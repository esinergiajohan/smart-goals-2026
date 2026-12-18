import { useState } from 'react'
import type { IngestStatus, ToderoStatus } from '../../../types/agents.ts'
import { Button } from '../../01-atoms/button/Button.tsx'
import { Switch } from '../../01-atoms/switch/Switch.tsx'
import './ingest-bar.scss'

interface IngestBarProps {
  status: IngestStatus
  onToggle: (enabled: boolean) => void
  onAutorun: (enabled: boolean) => void
  onRun: () => Promise<boolean>
  todero: ToderoStatus
  onTodero: () => Promise<boolean>
}

const ago = (iso: string) => {
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000))
  return minutes < 1 ? 'hace un momento' : minutes < 60 ? `hace ${minutes} min` : `hace ${Math.round(minutes / 60)} h`
}

const toderoSummary = (todero: ToderoStatus) =>
  todero.lastRunAt ? `Todero ${ago(todero.lastRunAt)}: ${todero.lastCount ?? 0} tickets${todero.lastCostUsd !== undefined ? ` · $${todero.lastCostUsd.toFixed(3)}` : ''}` : undefined

export function IngestBar({ status, onToggle, onAutorun, onRun, todero, onTodero }: IngestBarProps) {
  const [busy, setBusy] = useState(false)
  const running = busy || status.running

  const run = async () => {
    setBusy(true)
    await onRun()
    setBusy(false)
  }

  return (
    <div className="ingest-bar">
      <Switch checked={status.enabled} onChange={onToggle}>Vigilar Jira</Switch>
      <Switch checked={status.autorun} onChange={onAutorun}>Ejecutar los aprobados</Switch>
      <p className="ingest-bar__text">
        Cada {status.intervalMinutes} min, {status.workingHours}
        {status.enabled && !status.withinWorkingHours && ' · fuera de horario, en pausa'}
        {' · '}Lo nuevo y lo asignado a ti en Jira entra a «Por aprobar»; nada corre sin tu aprobación
        {status.lastRunAt && (
          <>
            {' · '}Última revisión {ago(status.lastRunAt)}: {status.lastJiraCount ?? 0} por aprobar
          </>
        )}
        {!todero.running && toderoSummary(todero) && <>{' · '}{toderoSummary(todero)}</>}
      </p>
      <Button onClick={run} disabled={running}>{running ? 'Revisando…' : 'Revisar Jira ahora'}</Button>
      <Button variant="success" onClick={() => void onTodero()} disabled={todero.running}>
        {todero.running ? (todero.progress ?? 'Todero recorriendo…') : 'Todero: recorrer mis tickets'}
      </Button>
      {status.lastError && <p className="ingest-bar__error" role="alert">{status.lastError}</p>}
      {todero.lastError && <p className="ingest-bar__error" role="alert">Todero: {todero.lastError}</p>}
    </div>
  )
}
