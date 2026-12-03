import { AdminPermission, UserRole } from '@/generated/prisma/enums'
import { prisma } from '@/lib/prisma'
import type { NotificationDb } from './types'

/**
 * Active staff who should hear about a staff event: every active OWNER plus every active ADMIN
 * holding at least one of the given permissions. Returns user ids (one notification each).
 */
export async function getStaffRecipientIds(
  permissions: readonly AdminPermission[],
  db: NotificationDb = prisma,
): Promise<string[]> {
  const staff = await db.user.findMany({
    where: {
      isActive: true,
      OR: [
        { role: UserRole.OWNER },
        ...(permissions.length
          ? [{ role: UserRole.ADMIN, adminPermissionGrants: { some: { permission: { in: [...permissions] } } } }]
          : []),
      ],
    },
    select: { id: true },
    orderBy: { createdAt: 'asc' },
  })
  return staff.map((s) => s.id)
}
