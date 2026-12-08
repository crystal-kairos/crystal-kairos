import { describe, it, expect } from 'vitest'
import { AuditAction } from '@/lib/services/audit.service'
import {
  AUTH_AUDIT_ACTIONS,
  NON_MUTATION_AUDIT_ACTIONS,
  READ_AUDIT_ACTIONS,
  UNAPPLIED_AUDIT_OUTCOMES,
  classifyAuditAction,
  getAuditEventClassLabel,
  getChangesDataWhere,
  isDataChangingAuditEvent,
  getAuditActionFilterForClass,
  parseAuditClassificationFilter,
} from '@/lib/domain/audit-classification'

describe('audit action classification (UF-03)', () => {
  it('classifies read-only inspection and export actions as READ', () => {
    expect(classifyAuditAction(AuditAction.SETTLEMENT_DOCUMENT_VIEWED)).toBe('READ')
    expect(classifyAuditAction(AuditAction.RECONCILIATION_EXPORTED)).toBe('READ')
    expect(classifyAuditAction(AuditAction.MEMBERS_EXPORTED)).toBe('READ')
    expect(classifyAuditAction(AuditAction.STAFF_MEMBER_BANK_VIEWED)).toBe('READ')
    expect(classifyAuditAction(AuditAction.STAFF_MEMBER_NOK_VIEWED)).toBe('READ')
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
    expect(classifyAuditAction(AuditAction.AUTH_MFA_SKIPPED_TRUSTED_DEVICE)).toBe('AUTH')
    expect(classifyAuditAction(AuditAction.AUTH_TRUSTED_DEVICE_ADDED)).toBe('AUTH')
    expect(classifyAuditAction(AuditAction.AUTH_TRUSTED_DEVICE_REVOKED)).toBe('AUTH')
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

  it('lists only real audit codes and covers every AUTH and read-only code of AuditAction', () => {
    const catalogue = new Set<string>(Object.values(AuditAction))

    // Every listed code exists in AuditAction (a typo or a planned code would silently
    // leak its events into "Changes data").
    const unknown = [...READ_AUDIT_ACTIONS, ...AUTH_AUDIT_ACTIONS].filter((a) => !catalogue.has(a))
    expect(unknown).toEqual([])

    // No duplicates inside the lists.
    expect(new Set(NON_MUTATION_AUDIT_ACTIONS).size).toBe(NON_MUTATION_AUDIT_ACTIONS.length)

    const authSet = new Set<string>(AUTH_AUDIT_ACTIONS)
    const readSet = new Set<string>(READ_AUDIT_ACTIONS)
    const missingAuth = [...catalogue].filter((a) => a.startsWith('AUTH.') && !authSet.has(a))
    expect(missingAuth).toEqual([])
    // AUTH list holds only AUTH.* codes.
    expect(AUTH_AUDIT_ACTIONS.filter((a) => !a.startsWith('AUTH.'))).toEqual([])

    // Codes named like a read (…VIEWED, …EXPORTED, …DOWNLOADED) must be in the READ list.
    const readLike = /(^|[._])(VIEWED|EXPORTED|DOWNLOADED)$/
    const missingRead = [...catalogue].filter(
      (a) => !a.startsWith('AUTH.') && readLike.test(a) && !readSet.has(a),
    )
    expect(missingRead).toEqual([])
  })

  it('treats failed, denied and blocked mutation attempts as not changing data', () => {
    expect(UNAPPLIED_AUDIT_OUTCOMES).toEqual(['FAILURE', 'DENIED', 'BLOCKED'])

    expect(isDataChangingAuditEvent(AuditAction.PAYMENT_CONFIRMED, 'SUCCESS')).toBe(true)
    expect(isDataChangingAuditEvent(AuditAction.PAYMENT_CONFIRMED, 'PENDING')).toBe(true)
    expect(isDataChangingAuditEvent(AuditAction.AD_HOC_CREATION_BLOCKED, 'BLOCKED')).toBe(false)
    expect(isDataChangingAuditEvent(AuditAction.ADMIN_PERMISSION_GRANTED, 'DENIED')).toBe(false)
    expect(isDataChangingAuditEvent(AuditAction.PAYMENT_CONFIRMED, 'FAILURE')).toBe(false)
    expect(isDataChangingAuditEvent(AuditAction.AUTH_SIGN_IN_SUCCESS, 'SUCCESS')).toBe(false)
    expect(isDataChangingAuditEvent(AuditAction.SETTLEMENT_DOCUMENT_VIEWED, 'SUCCESS')).toBe(false)

    expect(getChangesDataWhere()).toEqual({
      action: { notIn: [...NON_MUTATION_AUDIT_ACTIONS] },
      outcome: { notIn: ['FAILURE', 'DENIED', 'BLOCKED'] },
    })

    expect(getAuditEventClassLabel(AuditAction.AD_HOC_CREATION_BLOCKED, 'BLOCKED')).toEqual({
      actionClass: 'MUTATION',
      attempted: true,
      label: 'Attempted change (not applied)',
    })
    expect(getAuditEventClassLabel(AuditAction.PAYMENT_CONFIRMED, 'SUCCESS').label).toBe('Changes data')
    // A failed sign-in stays a sign-in event, not an "attempted change".
    expect(getAuditEventClassLabel(AuditAction.AUTH_SIGN_IN_FAILURE, 'FAILURE')).toEqual({
      actionClass: 'AUTH',
      attempted: false,
      label: 'Sign-in & security',
    })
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
