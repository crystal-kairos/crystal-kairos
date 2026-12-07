'use client'

import { useCallback, useEffect, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import {
  computeNextRefreshDelay,
  DEEP_IDLE_AFTER_MS,
  IDLE_AFTER_MS,
  MIN_REFRESH_GAP_MS,
  PAUSE_AFTER_IDLE_MS,
  PRIMARY_POLL_INTERVAL_MS,
  shouldRefreshOnVisibilityResume,
  type RefreshPolicy,
} from '@/features/realtime/refresh-policy'

export interface UseRefreshWhenVisibleOptions {
  /** Base polling interval in milliseconds (defaults to 15 000 ms). */
  intervalMs?: number
  /** Set to false to disable polling completely. */
  enabled?: boolean
  /** Optional route policy controlling idle backoff, pause threshold and cooldown. */
  policy?: RefreshPolicy
  /** Custom refresh runner. Defaults to Next.js `router.refresh()`. */
  onRefresh?: () => void | Promise<void>
  /** Skip automatic ticks while a modal dialog (`[role="dialog"]`) is open. */
  pauseWhenDialogOpen?: boolean
}

export interface LiveRefreshState {
  isActive: boolean
  isRefreshing: boolean
  isIdlePaused: boolean
  isOffline: boolean
  lastRefreshedAt: number | null
  refreshNow: () => void
}

const ACTIVITY_THROTTLE_MS = 10_000

function isDocumentVisible(): boolean {
  return typeof document === 'undefined' ? true : document.visibilityState === 'visible'
}

function isNavigatorOnline(): boolean {
  return typeof navigator === 'undefined' ? true : navigator.onLine !== false
}

function hasOpenModalDialog(): boolean {
  if (typeof document === 'undefined') return false
  return document.querySelector('[role="dialog"]') !== null
}

function resolveEffectivePolicy(options: UseRefreshWhenVisibleOptions): RefreshPolicy {
  if (options.policy) {
    if (options.intervalMs !== undefined && options.intervalMs !== options.policy.intervalMs) {
      return {
        ...options.policy,
        intervalMs: options.intervalMs,
        idleIntervalMs: Math.min(options.intervalMs * 2, 60_000),
      }
    }
    return options.policy
  }
  const intervalMs = options.intervalMs ?? PRIMARY_POLL_INTERVAL_MS
  return {
    strategy: 'polling',
    mode: 'page',
    scope: 'admin',
    intervalMs,
    idleIntervalMs: Math.min(intervalMs * 2, 60_000),
    maxIntervalMs: 60_000,
    idleAfterMs: IDLE_AFTER_MS,
    deepIdleAfterMs: DEEP_IDLE_AFTER_MS,
    pauseAfterIdleMs: PAUSE_AFTER_IDLE_MS,
    minGapMs: Math.min(MIN_REFRESH_GAP_MS, intervalMs),
    label: `Near-live · refreshes every ~${Math.round(intervalMs / 1000)} s while visible`,
  }
}

/**
 * Visibility-aware, single-flight polling hook for near-live Next.js dashboard updates (P4-06).
 *
 * - Calls `router.refresh()` (or a custom `onRefresh`) on a recursive timeout while the tab is
 *   visible and online, guaranteeing requests never overlap.
 * - Stops scheduling immediately when the tab becomes hidden or offline, and performs a
 *   cooldown-guarded catch-up refresh when returning to view.
 * - Steps down frequency during prolonged inactivity and pauses after extended idle time to
 *   prevent long-open tabs from generating unnecessary database load.
 * - Cleans up all timers and listeners on unmount.
 */
export function useRefreshWhenVisible(
  intervalOrOptions: number | UseRefreshWhenVisibleOptions = PRIMARY_POLL_INTERVAL_MS,
): LiveRefreshState {
  const options: UseRefreshWhenVisibleOptions =
    typeof intervalOrOptions === 'number' ? { intervalMs: intervalOrOptions } : intervalOrOptions

  const router = useRouter()
  const [isTransitionPending, startTransition] = useTransition()
  const [isCustomPending, setIsCustomPending] = useState(false)
  const [isIdlePaused, setIsIdlePaused] = useState(false)
  const [isOffline, setIsOffline] = useState(() => !isNavigatorOnline())
  const [lastRefreshedAt, setLastRefreshedAt] = useState<number | null>(null)

  const policy = resolveEffectivePolicy(options)
  const enabled = (options.enabled ?? true) && policy.mode !== 'none' && policy.intervalMs > 0
  const pauseWhenDialogOpen = options.pauseWhenDialogOpen ?? false

  const routerRef = useRef(router)
  const onRefreshRef = useRef(options.onRefresh)
  const policyRef = useRef(policy)

  useEffect(() => {
    routerRef.current = router
  }, [router])

  useEffect(() => {
    onRefreshRef.current = options.onRefresh
  }, [options.onRefresh])

  useEffect(() => {
    policyRef.current = policy
  }, [policy])

  const timerRef = useRef<number | null>(null)
  const mountedRef = useRef(true)
  const inFlightRef = useRef(false)
  const transitionPendingRef = useRef(false)
  const lastRefreshedAtRef = useRef<number | null>(null)
  const lastActivityAtRef = useRef<number>(0)
  const isIdlePausedRef = useRef(false)

  const clearScheduled = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const scheduleNextRef = useRef<() => void>(() => {})

  const runRefresh = useCallback(
    (source: 'auto' | 'manual') => {
      if (!mountedRef.current) return
      if (inFlightRef.current || transitionPendingRef.current) return
      if (!isNavigatorOnline()) {
        setIsOffline(true)
        return
      }
      if (source === 'auto') {
        if (!isDocumentVisible()) return
        if (pauseWhenDialogOpen && hasOpenModalDialog()) {
          scheduleNextRef.current()
          return
        }
        const now = Date.now()
        if (
          lastRefreshedAtRef.current !== null &&
          now - lastRefreshedAtRef.current < policyRef.current.minGapMs
        ) {
          scheduleNextRef.current()
          return
        }
      }

      clearScheduled()
      inFlightRef.current = true
      const customRunner = onRefreshRef.current

      if (customRunner) {
        setIsCustomPending(true)
        let result: void | Promise<void>
        try {
          result = customRunner()
        } catch {
          result = undefined
        }
        Promise.resolve(result)
          .catch(() => {
            // Keep polling resilient; individual callers/boundaries handle surfaced errors.
          })
          .finally(() => {
            inFlightRef.current = false
            if (!mountedRef.current) return
            const finishedAt = Date.now()
            lastRefreshedAtRef.current = finishedAt
            setLastRefreshedAt(finishedAt)
            setIsCustomPending(false)
            if (isDocumentVisible() && isNavigatorOnline()) {
              scheduleNextRef.current()
            }
          })
        return
      }

      const startedAt = Date.now()
      lastRefreshedAtRef.current = startedAt
      setLastRefreshedAt(startedAt)
      startTransition(() => {
        routerRef.current.refresh()
      })
      inFlightRef.current = false
      // Schedule next tick; if the RSC transition is still pending when it fires, it skips and
      // the transition-completion effect below reschedules once the transition finishes.
      scheduleNextRef.current()
    },
    [clearScheduled, pauseWhenDialogOpen],
  )

  const scheduleNext = useCallback(() => {
    clearScheduled()
    if (!mountedRef.current || !enabled) return
    if (!isDocumentVisible() || !isNavigatorOnline()) return

    const idleMs = lastActivityAtRef.current > 0 ? Date.now() - lastActivityAtRef.current : 0
    const delay = computeNextRefreshDelay(policyRef.current, idleMs)
    if (delay === null) {
      isIdlePausedRef.current = true
      setIsIdlePaused(true)
      return
    }
    if (isIdlePausedRef.current) {
      isIdlePausedRef.current = false
      setIsIdlePaused(false)
    }

    timerRef.current = window.setTimeout(() => {
      timerRef.current = null
      runRefresh('auto')
    }, delay)
  }, [clearScheduled, enabled, runRefresh])

  useEffect(() => {
    scheduleNextRef.current = scheduleNext
  }, [scheduleNext])

  // Keep transition ref synchronized so automatic ticks never overlap an active RSC refresh,
  // and reschedule if a slow transition finished after a tick was skipped.
  useEffect(() => {
    const wasPending = transitionPendingRef.current
    transitionPendingRef.current = isTransitionPending
    if (
      wasPending &&
      !isTransitionPending &&
      mountedRef.current &&
      enabled &&
      timerRef.current === null &&
      isDocumentVisible() &&
      isNavigatorOnline() &&
      !isIdlePausedRef.current
    ) {
      scheduleNextRef.current()
    }
  }, [enabled, isTransitionPending])

  useEffect(() => {
    mountedRef.current = true
    if (!enabled) {
      clearScheduled()
      return () => {
        mountedRef.current = false
        clearScheduled()
      }
    }

    if (lastActivityAtRef.current === 0) {
      lastActivityAtRef.current = Date.now()
    }
    isIdlePausedRef.current = false

    const handleVisibilityChange = () => {
      if (!mountedRef.current) return
      if (!isDocumentVisible()) {
        clearScheduled()
        return
      }
      if (!isNavigatorOnline() || isIdlePausedRef.current) return
      if (shouldRefreshOnVisibilityResume(lastRefreshedAtRef.current, Date.now(), policyRef.current)) {
        runRefresh('auto')
      } else {
        scheduleNext()
      }
    }

    const handleOffline = () => {
      if (!mountedRef.current) return
      setIsOffline(true)
      clearScheduled()
    }

    const handleOnline = () => {
      if (!mountedRef.current) return
      setIsOffline(false)
      if (!isDocumentVisible() || isIdlePausedRef.current) return
      runRefresh('auto')
    }

    const handleUserActivity = () => {
      const now = Date.now()
      if (!isIdlePausedRef.current && now - lastActivityAtRef.current < ACTIVITY_THROTTLE_MS) {
        return
      }
      const wasPaused = isIdlePausedRef.current
      lastActivityAtRef.current = now
      if (wasPaused && mountedRef.current) {
        isIdlePausedRef.current = false
        setIsIdlePaused(false)
        if (isDocumentVisible() && isNavigatorOnline()) {
          runRefresh('auto')
        }
      }
    }

    const initialDelay = computeNextRefreshDelay(
      policyRef.current,
      Math.max(0, Date.now() - lastActivityAtRef.current),
    )
    if (initialDelay !== null && isDocumentVisible() && isNavigatorOnline()) {
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null
        runRefresh('auto')
      }, initialDelay)
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    window.addEventListener('offline', handleOffline)
    window.addEventListener('online', handleOnline)
    window.addEventListener('pointerdown', handleUserActivity, { passive: true })
    window.addEventListener('keydown', handleUserActivity, { passive: true })
    window.addEventListener('scroll', handleUserActivity, { passive: true })

    return () => {
      mountedRef.current = false
      clearScheduled()
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('offline', handleOffline)
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('pointerdown', handleUserActivity)
      window.removeEventListener('keydown', handleUserActivity)
      window.removeEventListener('scroll', handleUserActivity)
    }
  }, [clearScheduled, enabled, policy.intervalMs, policy.mode, runRefresh, scheduleNext])

  const refreshNow = useCallback(() => {
    if (!enabled) return
    lastActivityAtRef.current = Date.now()
    if (isIdlePausedRef.current) {
      isIdlePausedRef.current = false
      setIsIdlePaused(false)
    }
    runRefresh('manual')
  }, [enabled, runRefresh])

  return {
    isActive: enabled && !isIdlePaused && !isOffline,
    isRefreshing: isTransitionPending || isCustomPending,
    isIdlePaused,
    isOffline,
    lastRefreshedAt,
    refreshNow,
  }
}
