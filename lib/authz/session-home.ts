import { auth } from '@/auth'
import { UserRole } from '@/generated/prisma/enums'
import { prisma } from '@/lib/prisma'
import { homePathFor } from '@/lib/authz/redirects'
import { checkSessionUser, type SessionUserClaims } from '@/lib/authz/session-user'

export interface ValidSessionUser {
  id: string
  role: UserRole
  homePath: string
}

interface SessionLike {
  user?: SessionUserClaims | null
}

/**
 * Validates a decoded Auth.js session against the database in read-only mode
 * (without extending idle expiry) and returns the user's dashboard path. Uses the same
 * check as the authorisation guards (`checkSessionUser`).
 *
 * Returns `null` when the guards would refuse the session, and also when the user has MFA
 * enabled and this session has not passed the MFA challenge (UF-01: MFA-pending sessions
 * count as not signed in on public/navigation screens).
 */
export async function resolveValidSessionUser(
  session: SessionLike | null | undefined,
  db: typeof prisma = prisma,
  now = new Date(),
): Promise<ValidSessionUser | null> {
  const check = await checkSessionUser(session?.user, { db, now, touch: false })
  if (!check.ok || check.mfaPending) {
    return null
  }

  return {
    id: check.user.id,
    role: check.user.role,
    homePath: homePathFor(check.user.role, check.user.id),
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
