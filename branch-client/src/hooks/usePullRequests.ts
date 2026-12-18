import { useEffect, useState } from 'react'
import { fetchPullRequests, syncPullRequests } from '../services/pullRequests.ts'
import type { Delivery } from '../types/pullRequest.ts'

const RETRY_MS = 65_000

export function usePullRequests(ticketKey: string, enabled: boolean) {
  const [deliveries, setDeliveries] = useState<Delivery[]>([])
  const [error, setError] = useState<string>()

  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    let retry: ReturnType<typeof setTimeout> | undefined
    const sync = () =>
      syncPullRequests(ticketKey)
        .then((data) => {
          if (controller.signal.aborted) return
          setDeliveries(data.deliveries)
          setError(undefined)
          if (data.rateLimited) retry = setTimeout(sync, RETRY_MS)
        })
        .catch((cause: unknown) => {
          if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'No se pudieron leer los PR')
        })
    fetchPullRequests(ticketKey, controller.signal)
      .then((data) => setDeliveries(data.deliveries))
      .catch(() => undefined)
      .finally(() => {
        if (!controller.signal.aborted) void sync()
      })
    return () => {
      controller.abort()
      clearTimeout(retry)
    }
  }, [ticketKey, enabled])

  return { deliveries, error }
}
