import { describe, expect, it } from 'vitest'
import {
  BADGE_ONLY_POLL_INTERVAL_MS,
  computeNextRefreshDelay,
  DEEP_IDLE_AFTER_MS,
  getRefreshPolicy,
  IDLE_AFTER_MS,
  MIN_REFRESH_GAP_MS,
  normalizePathname,
  PAUSE_AFTER_IDLE_MS,
  PRIMARY_POLL_INTERVAL_MS,
  SECONDARY_POLL_INTERVAL_MS,
  shouldRefreshOnVisibilityResume,
} from '@/features/realtime/refresh-policy'

describe('refresh-policy (P4-06)', () => {
  it('normalizes trailing slashes, query strings, and hashes', () => {
    expect(normalizePathname('/admin/verification/?tab=queue#top')).toBe('/admin/verification')
    expect(normalizePathname('/dashboard/user-1/')).toBe('/dashboard/user-1')
    expect(normalizePathname('/')).toBe('/')
  })

  it('enables primary page refresh (15s) on active admin dashboards and queues', () => {
    for (const path of [
      '/admin',
      '/admin/verification',
      '/admin/disbursements',
      '/admin/wallet-withdrawals',
      '/admin/notifications',
    ]) {
      const policy = getRefreshPolicy(path)
      expect(policy.scope).toBe('admin')
      expect(policy.mode).toBe('page')
      expect(policy.intervalMs).toBe(PRIMARY_POLL_INTERVAL_MS)
    }
  })

  it('enables secondary page refresh (20s) on admin secondary queues and product detail views', () => {
    for (const path of [
      '/admin/profile-changes',
      '/admin/recovery',
      '/admin/recovery/case-1',
      '/admin/reversals',
      '/admin/reconciliation/unidentified',
      '/admin/reconciliation/bank-postings',
      '/admin/settlements',
      '/admin/settlements/set-1',
      '/admin/loans/loan-123',
      '/admin/eajo/group-123',
      '/admin/savings/accounts/sav-123',
    ]) {
      const policy = getRefreshPolicy(path)
      expect(policy.scope).toBe('admin')
      expect(policy.mode).toBe('page')
      expect(policy.intervalMs).toBe(SECONDARY_POLL_INTERVAL_MS)
    }
  })

  it('limits admin forms, template editors, settings, and heavy lists to badge-only polling', () => {
    for (const path of [
      '/admin/activity',
      '/admin/members',
      '/admin/members/new',
      '/admin/members/mem-1',
      '/admin/loans',
      '/admin/loans/new',
      '/admin/loans/settings',
      '/admin/eajo',
      '/admin/eajo/new',
      '/admin/savings',
      '/admin/savings/new',
      '/admin/savings/prod-1/edit',
      '/admin/notifications/templates',
      '/admin/notifications/templates/tpl-1',
      '/admin/reconciliation',
      '/admin/reconciliation/rec-1',
      '/admin/settings',
      '/admin/settings/jobs',
      '/admin/settings/permissions',
    ]) {
      const policy = getRefreshPolicy(path)
      expect(policy.scope).toBe('admin')
      expect(policy.mode).toBe('badge-only')
      expect(policy.intervalMs).toBe(BADGE_ONLY_POLL_INTERVAL_MS)
    }
  })

  it('enables primary page refresh (15s) on live member dashboard and product views', () => {
    for (const path of [
      '/dashboard/user-1',
      '/dashboard/user-1/notifications',
      '/dashboard/user-1/wallet',
      '/dashboard/user-1/guarantees',
      '/dashboard/user-1/eajo',
      '/dashboard/user-1/loans',
      '/dashboard/user-1/loans/loan-42',
      '/dashboard/user-1/savings',
      '/dashboard/user-1/savings/sav-42',
    ]) {
      const policy = getRefreshPolicy(path)
      expect(policy.scope).toBe('member')
      expect(policy.mode).toBe('page')
      expect(policy.intervalMs).toBe(PRIMARY_POLL_INTERVAL_MS)
    }
  })

  it('limits member form and profile editing routes to badge-only polling', () => {
    for (const path of [
      '/dashboard/user-1/profile',
      '/dashboard/user-1/banks',
      '/dashboard/user-1/loans/new',
      '/dashboard/user-1/savings/new',
      '/dashboard/user-1/eajo/new',
    ]) {
      const policy = getRefreshPolicy(path)
      expect(policy.scope).toBe('member')
      expect(policy.mode).toBe('badge-only')
      expect(policy.intervalMs).toBe(BADGE_ONLY_POLL_INTERVAL_MS)
    }
  })

  it('disables polling on unauthenticated and non-dashboard routes', () => {
    for (const path of ['/', '/login', '/register', '/security', '/unauthorized', '/dashboard/style-test']) {
      const policy = getRefreshPolicy(path)
      expect(policy.scope).toBe('none')
      expect(policy.mode).toBe('none')
      expect(policy.intervalMs).toBe(0)
    }
  })

  it('backs off polling frequency during inactivity and pauses after extended idle time', () => {
    const policy = getRefreshPolicy('/admin/verification')
    expect(computeNextRefreshDelay(policy, 0)).toBe(PRIMARY_POLL_INTERVAL_MS)
    expect(computeNextRefreshDelay(policy, IDLE_AFTER_MS - 1)).toBe(PRIMARY_POLL_INTERVAL_MS)
    expect(computeNextRefreshDelay(policy, IDLE_AFTER_MS)).toBe(policy.idleIntervalMs)
    expect(computeNextRefreshDelay(policy, DEEP_IDLE_AFTER_MS)).toBe(policy.maxIntervalMs)
    expect(computeNextRefreshDelay(policy, PAUSE_AFTER_IDLE_MS)).toBeNull()

    const nonePolicy = getRefreshPolicy('/login')
    expect(computeNextRefreshDelay(nonePolicy, 0)).toBeNull()
  })

  it('enforces minimum cooldown when returning to a visible tab', () => {
    const policy = getRefreshPolicy('/admin')
    const now = 1_000_000
    expect(shouldRefreshOnVisibilityResume(null, now, policy)).toBe(true)
    expect(shouldRefreshOnVisibilityResume(now - (MIN_REFRESH_GAP_MS - 1), now, policy)).toBe(false)
    expect(shouldRefreshOnVisibilityResume(now - MIN_REFRESH_GAP_MS, now, policy)).toBe(true)
    expect(shouldRefreshOnVisibilityResume(null, now, getRefreshPolicy('/login'))).toBe(false)
  })
})
