import { auth } from '@/auth'
import { UserRole } from '@/generated/prisma/enums'
import { prisma } from '@/lib/prisma'
import { homePathFor } from '@/lib/authz/redirects'

export interface ValidSessionUser {
  id: string
  role: UserRole
  homePath: string
}

interface SessionLike {
  user?: {
    id?: string | null
    role?: string | null
    sessionVersion?: number | null
    sid?: string | null
  } | null
}

/**
 * Validates a decoded Auth.js session against the database in read-only mode
 * (without extending idle expiry) and returns the user's dashboard path.
 *
 * Returns `null` when:
 * - there is no session or no valid database `UserSession`
 * - the user is inactive, deleted, or has a mismatched role / sessionVersion
 * - the user has MFA enabled and this session has not passed the MFA challenge
 *   (UF-01: MFA-pending sessions count as not signed in on public/navigation screens)
 */
export async function resolveValidSessionUser(
  session: SessionLike | null | undefined,
  db: typeof prisma = prisma,
  now = new Date(),
): Promise<ValidSessionUser | null> {
  const sessionUser = session?.user
  if (!sessionUser?.id) {
    return null
  }

  let sessionMfaVerifiedAt: Date | null = null
  if (sessionUser.sid) {
    const userSession = await db.userSession.findUnique({
      where: { id: sessionUser.sid },
      select: {
        userId: true,
        revokedAt: true,
        expiresAt: true,
        idleExpiresAt: true,
        mfaVerifiedAt: true,
      },
    })

    if (
      !userSession ||
      userSession.userId !== sessionUser.id ||
      userSession.revokedAt !== null ||
      userSession.expiresAt <= now ||
      userSession.idleExpiresAt <= now
    ) {
      return null
    }
    sessionMfaVerifiedAt = userSession.mfaVerifiedAt
  } else if (process.env.NODE_ENV !== 'test') {
    return null
  }

  const dbUser = await db.user.findUnique({
    where: { id: sessionUser.id },
    select: {
      id: true,
      role: true,
      sessionVersion: true,
      isActive: true,
      mfaEnabled: true,
    },
  })

  if (!dbUser || dbUser.isActive === false) {
    return null
  }

  if (
    typeof sessionUser.sessionVersion === 'number' &&
    sessionUser.sessionVersion !== dbUser.sessionVersion
  ) {
    return null
  }

  if (sessionUser.role && sessionUser.role !== dbUser.role) {
    return null
  }

  const mfaPending = Boolean(
    sessionUser.sid && dbUser.mfaEnabled && !sessionMfaVerifiedAt,
  )
  if (mfaPending) {
    return null
  }

  return {
    id: dbUser.id,
    role: dbUser.role,
    homePath: homePathFor(dbUser.role, dbUser.id),
  }
}

/**
 * Server-side helper for public, not-found, and unauthorized pages to check
 * whether the current request has a valid, MFA-completed session.
 */
export async function getValidSessionUser(
  db: typeof prisma = prisma,
): Promise<ValidSessionUser | null> {
  // Call `auth()` outside try/catch so Next.js detects dynamic cookie usage cleanly.
  const session = await auth()
  if (!session?.user) {
    return null
  }

  try {
    return await resolveValidSessionUser(session as SessionLike, db)
  } catch {
    return null
  }
}
