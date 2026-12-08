import { describe, it, expect } from 'vitest'
import { AuditAction } from '@/lib/services/audit.service'
import {
  AUTH_AUDIT_ACTIONS,
  NON_MUTATION_AUDIT_ACTIONS,
  READ_AUDIT_ACTIONS,
  classifyAuditAction,
  getAuditActionFilterForClass,
  parseAuditClassificationFilter,
} from '@/lib/domain/audit-classification'

describe('audit action classification (UF-03)', () => {
  it('classifies read-only inspection and export actions as READ', () => {
    expect(classifyAuditAction(AuditAction.SETTLEMENT_DOCUMENT_VIEWED)).toBe('READ')
    expect(classifyAuditAction(AuditAction.RECONCILIATION_EXPORTED)).toBe('READ')
    expect(classifyAuditAction(AuditAction.STAFF_MEMBER_BANK_VIEWED)).toBe('READ')
    expect(classifyAuditAction(AuditAction.STAFF_MEMBER_NOK_VIEWED)).toBe('READ')
    expect(classifyAuditAction('MEMBERS.EXPORTED')).toBe('READ')
  })

  it('classifies sign-in, MFA challenge, step-up, sign-out and auth security actions as AUTH', () => {
    expect(classifyAuditAction(AuditAction.AUTH_SIGN_IN_SUCCESS)).toBe('AUTH')
    expect(classifyAuditAction(AuditAction.AUTH_SIGN_IN_FAILURE)).toBe('AUTH')
    expect(classifyAuditAction(AuditAction.AUTH_LOCKOUT)).toBe('AUTH')
    expect(classifyAuditAction(AuditAction.AUTH_MFA_ENROLLED)).toBe('AUTH')
    expect(classifyAuditAction(AuditAction.AUTH_MFA_RESET)).toBe('AUTH')
    expect(classifyAuditAction(AuditAction.AUTH_MFA_CHALLENGE_PASSED)).toBe('AUTH')
    expect(classifyAuditAction(AuditAction.AUTH_MFA_CHALLENGE_FAILED)).toBe('AUTH')
    expect(classifyAuditAction(AuditAction.AUTH_SESSION_REVOKED)).toBe('AUTH')
    expect(classifyAuditAction(AuditAction.AUTH_PASSWORD_SET)).toBe('AUTH')
    expect(classifyAuditAction(AuditAction.AUTH_PASSWORD_RESET)).toBe('AUTH')
    expect(classifyAuditAction(AuditAction.AUTH_STEP_UP_CONFIRMED)).toBe('AUTH')
    expect(classifyAuditAction(AuditAction.AUTH_STEP_UP_FAILED)).toBe('AUTH')
    expect(classifyAuditAction('AUTH.SIGN_OUT')).toBe('AUTH')
    expect(classifyAuditAction('AUTH.MFA_SKIPPED_TRUSTED_DEVICE')).toBe('AUTH')
    expect(classifyAuditAction('AUTH.TRUSTED_DEVICE_ADDED')).toBe('AUTH')
    expect(classifyAuditAction('AUTH.TRUSTED_DEVICE_REVOKED')).toBe('AUTH')
  })

  it('classifies financial, product, member, staff and setting mutations as MUTATION', () => {
    expect(classifyAuditAction(AuditAction.PAYMENT_CONFIRMED)).toBe('MUTATION')
    expect(classifyAuditAction(AuditAction.PAYMENT_REVERSED)).toBe('MUTATION')
    expect(classifyAuditAction(AuditAction.DISBURSEMENT_EXECUTED)).toBe('MUTATION')
    expect(classifyAuditAction(AuditAction.LOAN_APPROVED)).toBe('MUTATION')
    expect(classifyAuditAction(AuditAction.SAVINGS_PLAN_CREATED)).toBe('MUTATION')
    expect(classifyAuditAction(AuditAction.EAJO_PAYOUT_EXECUTED)).toBe('MUTATION')
    expect(classifyAuditAction(AuditAction.ADMIN_PERMISSION_GRANTED)).toBe('MUTATION')
    expect(classifyAuditAction(AuditAction.SETTING_CHANGED)).toBe('MUTATION')
    expect(classifyAuditAction(AuditAction.MEMBER_DEACTIVATED)).toBe('MUTATION')
    expect(classifyAuditAction(AuditAction.SETTLEMENT_CASE_ACTION)).toBe('MUTATION')
    expect(classifyAuditAction(AuditAction.SINGLE_OPERATOR_OVERRIDE)).toBe('MUTATION')
  })

  it('defaults unknown and future action codes to MUTATION so new codes are safe', () => {
    expect(classifyAuditAction('FUTURE.NEW_ACTION')).toBe('MUTATION')
    expect(classifyAuditAction('CUSTOM_ACTION')).toBe('MUTATION')
    expect(classifyAuditAction('')).toBe('MUTATION')
  })

  it('keeps READ and AUTH action lists disjoint and aligns Prisma filters with classifyAuditAction', () => {
    const readSet = new Set<string>(READ_AUDIT_ACTIONS)
    const authSet = new Set<string>(AUTH_AUDIT_ACTIONS)

    for (const action of READ_AUDIT_ACTIONS) {
      expect(authSet.has(action)).toBe(false)
    }

    const readFilter = getAuditActionFilterForClass('READ')
    const authFilter = getAuditActionFilterForClass('AUTH')
    const mutationFilter = getAuditActionFilterForClass('MUTATION')

    expect('in' in readFilter).toBe(true)
    expect('in' in authFilter).toBe(true)
    expect('notIn' in mutationFilter).toBe(true)

    if ('in' in readFilter) expect(readFilter.in).toEqual([...READ_AUDIT_ACTIONS])
    if ('in' in authFilter) expect(authFilter.in).toEqual([...AUTH_AUDIT_ACTIONS])
    if ('notIn' in mutationFilter) {
      expect(mutationFilter.notIn).toEqual([...NON_MUTATION_AUDIT_ACTIONS])
    }

    const matchesFilter = (
      action: string,
      filter: { in: string[] } | { notIn: string[] },
    ) => ('in' in filter ? filter.in.includes(action) : !filter.notIn.includes(action))

    // Every catalogue action must match its own classification filter and neither of the others.
    for (const action of Object.values(AuditAction)) {
      const cls = classifyAuditAction(action)
      expect(matchesFilter(action, readFilter)).toBe(cls === 'READ')
      expect(matchesFilter(action, authFilter)).toBe(cls === 'AUTH')
      expect(matchesFilter(action, mutationFilter)).toBe(cls === 'MUTATION')

      // Every AUTH.* action in the catalogue belongs to AUTH; no other catalogue action should.
      if (action.startsWith('AUTH.')) {
        expect(cls).toBe('AUTH')
      } else if (readSet.has(action)) {
        expect(cls).toBe('READ')
      } else {
        expect(cls).toBe('MUTATION')
      }
    }
  })

  it('normalises URL and client filter values with parseAuditClassificationFilter', () => {
    expect(parseAuditClassificationFilter('READ')).toBe('READ')
    expect(parseAuditClassificationFilter('MUTATION')).toBe('MUTATION')
    expect(parseAuditClassificationFilter('AUTH')).toBe('AUTH')
    expect(parseAuditClassificationFilter('ALL')).toBe('ALL')
    expect(parseAuditClassificationFilter(undefined)).toBe('ALL')
    expect(parseAuditClassificationFilter(null)).toBe('ALL')
    expect(parseAuditClassificationFilter('UNKNOWN')).toBe('ALL')
    expect(parseAuditClassificationFilter('read')).toBe('ALL')
  })
})
