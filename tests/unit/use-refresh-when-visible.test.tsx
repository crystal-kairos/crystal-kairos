import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { useRefreshWhenVisible } from '@/hooks/useRefreshWhenVisible'
import {
  DEEP_IDLE_AFTER_MS,
  getRefreshPolicy,
  IDLE_AFTER_MS,
  PAUSE_AFTER_IDLE_MS,
} from '@/features/realtime/refresh-policy'

const mockRefresh = vi.fn()

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: mockRefresh,
    push: vi.fn(),
    replace: vi.fn(),
    prefetch: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
  }),
}))

function setVisibilityState(state: DocumentVisibilityState) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state,
  })
  document.dispatchEvent(new Event('visibilitychange'))
}

function setOnlineState(online: boolean) {
  Object.defineProperty(navigator, 'onLine', {
    configurable: true,
    value: online,
  })
  window.dispatchEvent(new Event(online ? 'online' : 'offline'))
}

describe('useRefreshWhenVisible (P4-06)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    mockRefresh.mockReset()
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    })
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: true,
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('refreshes at the configured interval while the tab is visible and clears timer on unmount', () => {
    const { unmount } = renderHook(() => useRefreshWhenVisible(15_000))

    expect(mockRefresh).not.toHaveBeenCalled()

    act(() => {
      vi.advanceTimersByTime(15_000)
    })
    expect(mockRefresh).toHaveBeenCalledTimes(1)

    act(() => {
      vi.advanceTimersByTime(15_000)
    })
    expect(mockRefresh).toHaveBeenCalledTimes(2)

    unmount()

    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(mockRefresh).toHaveBeenCalledTimes(2)
  })

  it('stops polling when the tab is hidden and performs a cooldown-guarded catch-up when visible again', () => {
    renderHook(() => useRefreshWhenVisible(15_000))

    // Hide the tab before the first tick
    act(() => {
      setVisibilityState('hidden')
      vi.advanceTimersByTime(60_000)
    })
    expect(mockRefresh).not.toHaveBeenCalled()

    // Returning to visible triggers one catch-up refresh
    act(() => {
      setVisibilityState('visible')
    })
    expect(mockRefresh).toHaveBeenCalledTimes(1)

    // Rapid hide/show within minGapMs (5s) does NOT burst another refresh
    act(() => {
      vi.advanceTimersByTime(1_000)
      setVisibilityState('hidden')
      setVisibilityState('visible')
    })
    expect(mockRefresh).toHaveBeenCalledTimes(1)

    // Normal schedule continues while visible
    act(() => {
      vi.advanceTimersByTime(15_000)
    })
    expect(mockRefresh).toHaveBeenCalledTimes(2)
  })

  it('prevents overlapping requests when an async refresh stays in flight across intervals', async () => {
    let resolveFirst: (() => void) | null = null
    const slowRefresh = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveFirst = resolve
        }),
    )

    renderHook(() => useRefreshWhenVisible({ intervalMs: 10_000, onRefresh: slowRefresh }))

    // First tick fires at 10s
    act(() => {
      vi.advanceTimersByTime(10_000)
    })
    expect(slowRefresh).toHaveBeenCalledTimes(1)

    // Advancing 60s while the first request is still pending must NOT start overlapping calls
    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(slowRefresh).toHaveBeenCalledTimes(1)

    // Once the first request settles, the next interval is scheduled cleanly
    await act(async () => {
      resolveFirst?.()
      await Promise.resolve()
    })

    act(() => {
      vi.advanceTimersByTime(10_000)
    })
    expect(slowRefresh).toHaveBeenCalledTimes(2)
  })

  it('backs off frequency on a long-open idle dashboard and pauses after extended inactivity', () => {
    const policy = getRefreshPolicy('/admin/verification')
    const { result } = renderHook(() => useRefreshWhenVisible({ policy }))

    // Active period: ticks every 15s (t = 15s)
    act(() => {
      vi.advanceTimersByTime(15_000)
    })
    expect(mockRefresh).toHaveBeenCalledTimes(1)

    // Move to exact idleAfterMs boundary (t = 300s) without interaction
    act(() => {
      vi.advanceTimersByTime(IDLE_AFTER_MS - 15_000)
    })
    const callsAtIdle = mockRefresh.mock.calls.length

    // Now delay is 30s (idleIntervalMs): advancing 15s should NOT fire, another 15s fires once
    act(() => {
      vi.advanceTimersByTime(15_000)
    })
    expect(mockRefresh.mock.calls.length).toBe(callsAtIdle)

    act(() => {
      vi.advanceTimersByTime(15_000)
    })
    expect(mockRefresh.mock.calls.length).toBe(callsAtIdle + 1)

    // Move past deepIdleAfterMs + pauseAfterIdleMs: polling pauses automatically
    act(() => {
      vi.advanceTimersByTime(DEEP_IDLE_AFTER_MS + PAUSE_AFTER_IDLE_MS)
    })
    expect(result.current.isIdlePaused).toBe(true)
    const callsWhenPaused = mockRefresh.mock.calls.length

    // Further waiting produces zero requests while paused
    act(() => {
      vi.advanceTimersByTime(120_000)
    })
    expect(mockRefresh.mock.calls.length).toBe(callsWhenPaused)

    // User interaction (or refreshNow) resumes polling immediately
    act(() => {
      result.current.refreshNow()
    })
    expect(result.current.isIdlePaused).toBe(false)
    expect(mockRefresh.mock.calls.length).toBe(callsWhenPaused + 1)
  })

  it('pauses when offline and resumes when the browser comes back online', () => {
    const { result } = renderHook(() => useRefreshWhenVisible(15_000))

    act(() => {
      setOnlineState(false)
      vi.advanceTimersByTime(45_000)
    })
    expect(result.current.isOffline).toBe(true)
    expect(mockRefresh).not.toHaveBeenCalled()

    act(() => {
      setOnlineState(true)
    })
    expect(result.current.isOffline).toBe(false)
    expect(mockRefresh).toHaveBeenCalledTimes(1)
  })

  it('skips automatic refresh ticks while a modal dialog is open when pauseWhenDialogOpen is true', () => {
    renderHook(() => useRefreshWhenVisible({ intervalMs: 15_000, pauseWhenDialogOpen: true }))

    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    document.body.appendChild(dialog)

    act(() => {
      vi.advanceTimersByTime(30_000)
    })
    expect(mockRefresh).not.toHaveBeenCalled()

    dialog.remove()

    act(() => {
      vi.advanceTimersByTime(15_000)
    })
    expect(mockRefresh).toHaveBeenCalledTimes(1)
  })
})
