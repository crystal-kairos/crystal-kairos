import { describe, expect, it, vi } from 'vitest'

vi.mock('@/auth', () => ({
  auth: vi.fn().mockResolvedValue(null),
}))

import { UserRole } from '@/generated/prisma/enums'
import { resolveValidSessionUser } from '@/lib/authz/session-home'

function makeMockDb(params: {
  sessionRow?: {
    userId: string
    revokedAt: Date | null
    expiresAt: Date
    idleExpiresAt: Date
    mfaVerifiedAt: Date | null
  } | null
  userRow?: {
    id: string
    role: UserRole
    sessionVersion: number
    isActive: boolean
    mfaEnabled: boolean
  } | null
}) {
  return {
    userSession: {
      // The session row includes its user (`checkUserSession` reads `user.isActive`).
      findUnique: vi.fn().mockResolvedValue(
        params.sessionRow
          ? { ...params.sessionRow, user: params.userRow ?? { isActive: true } }
          : null,
      ),
      update: vi.fn(),
    },
    user: {
      findUnique: vi.fn().mockResolvedValue(params.userRow ?? null),
    },
  } as unknown as Parameters<typeof resolveValidSessionUser>[1]
}

describe('Unit: resolveValidSessionUser (UF-01)', () => {
  const now = new Date('2026-12-08T12:00:00.000Z')
  const future = new Date('2026-12-08T20:00:00.000Z')
  const past = new Date('2026-12-08T10:00:00.000Z')

  it('returns null when there is no session', async () => {
    const db = makeMockDb({})
    expect(await resolveValidSessionUser(null, db, now)).toBeNull()
    expect(await resolveValidSessionUser({ user: null }, db, now)).toBeNull()
  })

  it('returns member dashboard path for an active member session without MFA', async () => {
    const db = makeMockDb({
      sessionRow: {
        userId: 'mem-1',
        revokedAt: null,
        expiresAt: future,
        idleExpiresAt: future,
        mfaVerifiedAt: null,
      },
      userRow: {
        id: 'mem-1',
        role: UserRole.USER,
        sessionVersion: 1,
        isActive: true,
        mfaEnabled: false,
      },
    })

    const result = await resolveValidSessionUser(
      { user: { id: 'mem-1', role: 'USER', sessionVersion: 1, sid: 'sid-1' } },
      db,
      now,
    )

    expect(result).toEqual({
      id: 'mem-1',
      role: UserRole.USER,
      homePath: '/dashboard/mem-1',
    })
    // Read-only: showing a page must not extend the session's idle expiry.
    expect(
      (db as unknown as { userSession: { update: ReturnType<typeof vi.fn> } }).userSession.update,
    ).not.toHaveBeenCalled()
  })

  it('returns /admin for an MFA-verified owner or admin session', async () => {
    const db = makeMockDb({
      sessionRow: {
        userId: 'own-1',
        revokedAt: null,
        expiresAt: future,
        idleExpiresAt: future,
        mfaVerifiedAt: past,
      },
      userRow: {
        id: 'own-1',
        role: UserRole.OWNER,
        sessionVersion: 2,
        isActive: true,
        mfaEnabled: true,
      },
    })

    const result = await resolveValidSessionUser(
      { user: { id: 'own-1', role: 'OWNER', sessionVersion: 2, sid: 'sid-2' } },
      db,
      now,
    )

    expect(result).toEqual({
      id: 'own-1',
      role: UserRole.OWNER,
      homePath: '/admin',
    })
  })

  it('treats an MFA-pending session as not signed in', async () => {
    const db = makeMockDb({
      sessionRow: {
        userId: 'own-1',
        revokedAt: null,
        expiresAt: future,
        idleExpiresAt: future,
        mfaVerifiedAt: null,
      },
      userRow: {
        id: 'own-1',
        role: UserRole.OWNER,
        sessionVersion: 2,
        isActive: true,
        mfaEnabled: true,
      },
    })

    const result = await resolveValidSessionUser(
      { user: { id: 'own-1', role: 'OWNER', sessionVersion: 2, sid: 'sid-3' } },
      db,
      now,
    )

    expect(result).toBeNull()
  })

  it('returns null for revoked, idle-expired, or absolute-expired sessions', async () => {
    for (const sessionRow of [
      {
        userId: 'mem-1',
        revokedAt: past,
        expiresAt: future,
        idleExpiresAt: future,
        mfaVerifiedAt: null,
      },
      {
        userId: 'mem-1',
        revokedAt: null,
        expiresAt: past,
        idleExpiresAt: future,
        mfaVerifiedAt: null,
      },
      {
        userId: 'mem-1',
        revokedAt: null,
        expiresAt: future,
        idleExpiresAt: past,
        mfaVerifiedAt: null,
      },
    ]) {
      const db = makeMockDb({
        sessionRow,
        userRow: {
          id: 'mem-1',
          role: UserRole.USER,
          sessionVersion: 1,
          isActive: true,
          mfaEnabled: false,
        },
      })
      expect(
        await resolveValidSessionUser(
          { user: { id: 'mem-1', role: 'USER', sessionVersion: 1, sid: 'sid-x' } },
          db,
          now,
        ),
      ).toBeNull()
    }
  })

  it('returns null for inactive users or mismatched sessionVersion / role', async () => {
    for (const userRow of [
      { id: 'mem-1', role: UserRole.USER, sessionVersion: 1, isActive: false, mfaEnabled: false },
      { id: 'mem-1', role: UserRole.USER, sessionVersion: 2, isActive: true, mfaEnabled: false },
      { id: 'mem-1', role: UserRole.ADMIN, sessionVersion: 1, isActive: true, mfaEnabled: false },
    ]) {
      const db = makeMockDb({
        sessionRow: {
          userId: 'mem-1',
          revokedAt: null,
          expiresAt: future,
          idleExpiresAt: future,
          mfaVerifiedAt: null,
        },
        userRow,
      })
      expect(
        await resolveValidSessionUser(
          { user: { id: 'mem-1', role: 'USER', sessionVersion: 1, sid: 'sid-y' } },
          db,
          now,
        ),
      ).toBeNull()
    }
  })
})
