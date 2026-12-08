import type { UserRole } from '@/generated/prisma/enums'
import { prisma } from '@/lib/prisma'
import { checkUserSession, validateAndTouchUserSession } from '@/lib/authz/sessions'

/**
 * The single check of a decoded Auth.js session against the database, shared by the
 * authorisation guards (`lib/authz/guards.ts`) and the navigation helpers
 * (`lib/authz/session-home.ts`), so the two can never disagree about who is signed in.
 */

export interface SessionUserClaims {
  id?: string | null
  role?: string | null
  sessionVersion?: number | null
  sid?: string | null
}

export interface SessionDbUser {
  id: string
  email: string
  name: string
  role: UserRole
  sessionVersion: number
  mfaEnabled: boolean
  isActive: boolean
}

export type SessionUserFailure =
  | 'NO_SESSION'
  | 'SESSION_INVALID'
  | 'NO_SESSION_ROW'
  | 'USER_NOT_FOUND'
  | 'USER_DEACTIVATED'
  | 'SESSION_VERSION_CHANGED'
  | 'ROLE_CHANGED'

export type SessionUserCheck =
  | { ok: true; user: SessionDbUser; mfaPending: boolean }
  | { ok: false; reason: SessionUserFailure }

export interface CheckSessionUserOptions {
  db?: typeof prisma
  now?: Date
  /** Extend the session's idle expiry (guards do; merely showing a page does not). */
  touch?: boolean
}

/**
 * Sessions without a database session id (`sid`) only exist in unit/integration tests,
 * where the Auth.js session is mocked. Real sign-ins always create a UserSession (P1-07).
 */
export function isSessionlessTestContext(): boolean {
  return process.env.NODE_ENV === 'test'
}

export async function checkSessionUser(
  sessionUser: SessionUserClaims | null | undefined,
  options: CheckSessionUserOptions = {},
): Promise<SessionUserCheck> {
  const { db = prisma, now = new Date(), touch = false } = options

  if (!sessionUser?.id) {
    return { ok: false, reason: 'NO_SESSION' }
  }

  // 1. Every real session is backed by a UserSession row (P1-07): validate it.
  let sessionMfaVerifiedAt: Date | null = null
  if (sessionUser.sid) {
    const validation = touch
      ? await validateAndTouchUserSession(sessionUser.sid, now, db)
      : await checkUserSession(sessionUser.sid, now, db)
    if (!validation.valid || !validation.session || validation.session.userId !== sessionUser.id) {
      return { ok: false, reason: 'SESSION_INVALID' }
    }
    sessionMfaVerifiedAt = validation.session.mfaVerifiedAt
  } else if (!isSessionlessTestContext()) {
    return { ok: false, reason: 'NO_SESSION_ROW' }
  }

  const dbUser = await db.user.findUnique({
    where: { id: sessionUser.id },
    select: {
      id: true,
      email: true,
      name: true,
      role: true,
      sessionVersion: true,
      mfaEnabled: true,
      isActive: true,
    },
  })

  if (!dbUser) {
    return { ok: false, reason: 'USER_NOT_FOUND' }
  }
  if (dbUser.isActive === false) {
    return { ok: false, reason: 'USER_DEACTIVATED' }
  }
  if (
    typeof sessionUser.sessionVersion === 'number' &&
    sessionUser.sessionVersion !== dbUser.sessionVersion
  ) {
    return { ok: false, reason: 'SESSION_VERSION_CHANGED' }
  }
  if (sessionUser.role && sessionUser.role !== dbUser.role) {
    return { ok: false, reason: 'ROLE_CHANGED' }
  }

  // 2. MFA login challenge (P1-07, D-16): an MFA-enabled user's session must have passed it.
  const mfaPending = Boolean(sessionUser.sid && dbUser.mfaEnabled && !sessionMfaVerifiedAt)

  return { ok: true, user: dbUser, mfaPending }
}
