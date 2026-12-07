import { useCallback, useEffect, useState } from 'react'
import * as agentsApi from '../services/agents.ts'
import type { AgentsOverview } from '../types/agents.ts'

const POLL_MS = 5_000

export function useAgents() {
  const [overview, setOverview] = useState<AgentsOverview>()
  const [error, setError] = useState<string>()

  useEffect(() => {
    const controller = new AbortController()
    const load = () => {
      if (document.visibilityState !== 'visible') return
      agentsApi
        .fetchAgents(controller.signal)
        .then((data) => {
          setOverview(data)
          setError(undefined)
        })
        .catch((cause: unknown) => {
          if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'No se pudo cargar el panel')
        })
    }
    load()
    const timer = setInterval(load, POLL_MS)
    document.addEventListener('visibilitychange', load)
    return () => {
      controller.abort()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', load)
    }
  }, [])

  const run = useCallback(async (task: () => Promise<AgentsOverview>) => {
    try {
      setOverview(await task())
      setError(undefined)
      return true
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo completar la acción')
      return false
    }
  }, [])

  return { overview, error, run, api: agentsApi }
}

export type AgentsActions = ReturnType<typeof useAgents>

export function useNow(intervalMs = 1_000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(timer)
  }, [intervalMs])
  return now
}
