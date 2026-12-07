/**
 * Near-live dashboard refresh policy (P4-06).
 *
 * Crystal Kairos uses visibility-aware polling rather than an always-open WebSocket connection
 * (no extra hosting cost or realtime vendor credentials). Polling updates authenticated views
 * automatically without manual browser reloads, making them *near-live* (typically 15–20 s
 * behind server writes) rather than instantaneous.
 *
 * Future realtime migration boundary:
 * When a managed realtime provider is introduced, replace the polling driver with an
 * implementation of {@link RealtimeRefreshAdapter} subscribed to *private* per-user or
 * role-scoped channels (`private-user-<id>`, `private-admin-queues`). Never publish sensitive
 * member, receipt, bank or payment data onto public broadcast channels.
 */

export type RefreshStrategy = 'polling'
export type RefreshMode = 'page' | 'badge-only' | 'none'
export type RefreshScope = 'admin' | 'member' | 'none'

export interface RefreshPolicy {
  strategy: RefreshStrategy
  mode: RefreshMode
  scope: RefreshScope
  /** Base polling interval (ms) while the tab is visible and the user is active. */
  intervalMs: number
  /** Backed-off interval (ms) after {@link idleAfterMs} of inactivity. */
  idleIntervalMs: number
  /** Maximum backed-off interval (ms) after {@link deepIdleAfterMs} of inactivity. */
  maxIntervalMs: number
  /** Milliseconds of inactivity before stepping down to {@link idleIntervalMs}. */
  idleAfterMs: number
  /** Milliseconds of inactivity before stepping down to {@link maxIntervalMs}. */
  deepIdleAfterMs: number
  /** Milliseconds of continuous inactivity before pausing automatic refreshes until interaction. */
  pauseAfterIdleMs: number
  /** Minimum cooldown (ms) between consecutive automatic refreshes (prevents bursts on tab flicker). */
  minGapMs: number
  /** Human-readable description for UI tooltips. */
  label: string
}

/**
 * Adapter contract for replacing polling with a private realtime channel provider later.
 * Channels must always be authenticated server-side; payloads should carry lightweight
 * invalidation signals rather than raw member/payment records.
 */
export interface RealtimeRefreshAdapter {
  readonly strategy: string
  subscribe: (onInvalidate: () => void) => () => void
}

export const PRIMARY_POLL_INTERVAL_MS = 15_000
export const SECONDARY_POLL_INTERVAL_MS = 20_000
export const BADGE_ONLY_POLL_INTERVAL_MS = 30_000

export const IDLE_AFTER_MS = 5 * 60_000
export const DEEP_IDLE_AFTER_MS = 15 * 60_000
export const PAUSE_AFTER_IDLE_MS = 60 * 60_000
export const MIN_REFRESH_GAP_MS = 5_000

const NONE_POLICY: RefreshPolicy = {
  strategy: 'polling',
  mode: 'none',
  scope: 'none',
  intervalMs: 0,
  idleIntervalMs: 0,
  maxIntervalMs: 0,
  idleAfterMs: IDLE_AFTER_MS,
  deepIdleAfterMs: DEEP_IDLE_AFTER_MS,
  pauseAfterIdleMs: PAUSE_AFTER_IDLE_MS,
  minGapMs: MIN_REFRESH_GAP_MS,
  label: 'Automatic refresh off',
}

function makePolicy(
  scope: Exclude<RefreshScope, 'none'>,
  mode: Exclude<RefreshMode, 'none'>,
  intervalMs: number,
  label: string,
): RefreshPolicy {
  const idleIntervalMs = Math.min(intervalMs * 2, 60_000)
  return {
    strategy: 'polling',
    mode,
    scope,
    intervalMs,
    idleIntervalMs,
    maxIntervalMs: 60_000,
    idleAfterMs: IDLE_AFTER_MS,
    deepIdleAfterMs: DEEP_IDLE_AFTER_MS,
    pauseAfterIdleMs: PAUSE_AFTER_IDLE_MS,
    minGapMs: MIN_REFRESH_GAP_MS,
    label,
  }
}

/** Strips query string, hash, and trailing slashes (except root `/`). */
export function normalizePathname(pathname: string): string {
  const clean = pathname.split(/[?#]/, 1)[0] ?? ''
  if (clean.length > 1 && clean.endsWith('/')) {
    return clean.replace(/\/+$/, '') || '/'
  }
  return clean || '/'
}

const ADMIN_PRIMARY_PATHS = new Set([
  '/admin',
  '/admin/verification',
  '/admin/disbursements',
  '/admin/wallet-withdrawals',
  '/admin/notifications',
])

const ADMIN_SECONDARY_EXACT_PATHS = new Set([
  '/admin/profile-changes',
  '/admin/recovery',
  '/admin/reversals',
  '/admin/reconciliation/unidentified',
  '/admin/reconciliation/bank-postings',
  '/admin/settlements',
])

const ADMIN_SECONDARY_PATTERNS: RegExp[] = [
  /^\/admin\/recovery\/[^/]+$/,
  /^\/admin\/settlements\/[^/]+$/,
  // P4-05 campaign detail: delivery progress while a broadcast is dispatching
  /^\/admin\/notifications\/broadcasts\/[^/]+$/,
  /^\/admin\/savings\/accounts\/[^/]+$/,
  // Detail views for loans and e-ajo (exclude creation / settings routes)
  /^\/admin\/loans\/(?!new$|settings$)[^/]+$/,
  /^\/admin\/eajo\/(?!new$)[^/]+$/,
]

function getAdminRefreshPolicy(pathname: string): RefreshPolicy {
  if (ADMIN_PRIMARY_PATHS.has(pathname)) {
    return makePolicy('admin', 'page', PRIMARY_POLL_INTERVAL_MS, 'Near-live · refreshes every ~15 s while visible')
  }
  if (
    ADMIN_SECONDARY_EXACT_PATHS.has(pathname) ||
    ADMIN_SECONDARY_PATTERNS.some((re) => re.test(pathname))
  ) {
    return makePolicy('admin', 'page', SECONDARY_POLL_INTERVAL_MS, 'Near-live · refreshes every ~20 s while visible')
  }
  return makePolicy(
    'admin',
    'badge-only',
    BADGE_ONLY_POLL_INTERVAL_MS,
    'Notification badge checks every ~30 s while visible',
  )
}

const MEMBER_EXCLUDED_SUBPATHS = new Set([
  'profile',
  'banks',
  'loans/new',
  'savings/new',
  'eajo/new',
])

const MEMBER_LIVE_SUBPATH_PATTERNS: RegExp[] = [
  /^$/,
  /^notifications$/,
  /^wallet$/,
  /^guarantees$/,
  /^eajo$/,
  /^loans$/,
  /^loans\/[^/]+$/,
  /^savings$/,
  /^savings\/[^/]+$/,
]

function getMemberRefreshPolicy(pathname: string): RefreshPolicy {
  // Expected shape: /dashboard/<userId> or /dashboard/<userId>/<subpath>
  const match = pathname.match(/^\/dashboard\/([^/]+)(?:\/(.*))?$/)
  if (!match) return NONE_POLICY

  const userSegment = match[1]
  if (!userSegment || userSegment === 'style-test') {
    return NONE_POLICY
  }

  const subpath = match[2] ?? ''
  if (MEMBER_EXCLUDED_SUBPATHS.has(subpath)) {
    return makePolicy(
      'member',
      'badge-only',
      BADGE_ONLY_POLL_INTERVAL_MS,
      'Notification badge checks every ~30 s while visible',
    )
  }

  if (MEMBER_LIVE_SUBPATH_PATTERNS.some((re) => re.test(subpath))) {
    return makePolicy('member', 'page', PRIMARY_POLL_INTERVAL_MS, 'Near-live · refreshes every ~15 s while visible')
  }

  return makePolicy(
    'member',
    'badge-only',
    BADGE_ONLY_POLL_INTERVAL_MS,
    'Notification badge checks every ~30 s while visible',
  )
}

/**
 * Returns the refresh policy for a pathname.
 * Only authenticated `/admin` and `/dashboard/<userId>` areas are refreshed; form, editor,
 * settings and archive pages are limited to lightweight unread-badge polling (`badge-only`).
 */
export function getRefreshPolicy(pathname: string): RefreshPolicy {
  const normalized = normalizePathname(pathname)
  if (normalized === '/admin' || normalized.startsWith('/admin/')) {
    return getAdminRefreshPolicy(normalized)
  }
  if (normalized.startsWith('/dashboard/')) {
    return getMemberRefreshPolicy(normalized)
  }
  return NONE_POLICY
}

/**
 * Computes the next polling delay (ms) based on how long the user has been idle,
 * or `null` when polling should pause until the user interacts again.
 */
export function computeNextRefreshDelay(policy: RefreshPolicy, idleMs: number): number | null {
  if (policy.mode === 'none' || policy.intervalMs <= 0) return null
  const safeIdle = Math.max(0, idleMs)
  if (safeIdle >= policy.pauseAfterIdleMs) return null
  if (safeIdle >= policy.deepIdleAfterMs) return policy.maxIntervalMs
  if (safeIdle >= policy.idleAfterMs) return policy.idleIntervalMs
  return policy.intervalMs
}

/**
 * Returns true if returning to a visible tab should trigger an immediate catch-up refresh
 * without violating the minimum refresh gap.
 */
export function shouldRefreshOnVisibilityResume(
  lastRefreshedAtMs: number | null,
  nowMs: number,
  policy: RefreshPolicy,
): boolean {
  if (policy.mode === 'none') return false
  if (lastRefreshedAtMs === null) return true
  return nowMs - lastRefreshedAtMs >= policy.minGapMs
}
