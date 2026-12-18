import { useCallback, useState } from 'react'
import { fetchPendingAlerts } from '../services/jira.ts'
import type { PendingComment } from '../types/jira.ts'
import { useAutoRefresh } from './useAutoRefresh.ts'

export function usePendingAlerts(): Map<string, PendingComment> {
  const [alerts, setAlerts] = useState<Map<string, PendingComment>>(new Map())

  const load = useCallback((signal: AbortSignal) => {
    fetchPendingAlerts(signal)
      .then((items) => setAlerts(new Map(items.map((item) => [item.key, item.pendingComment]))))
      .catch(() => undefined)
  }, [])

  useAutoRefresh(load)

  return alerts
}
