'use client'

import { adminNavItems } from './data'
import Sidebar from './Sidebar'
import { AdminPermission, UserRole } from '@/generated/prisma/enums'
import {
  canAccessAdminNavSection,
  hasPermissionInSet,
} from '@/lib/authz/permissions'
import { useMemo } from 'react'

interface AdminSidebarProps {
  role?: UserRole
  permissions?: readonly AdminPermission[]
  homeHref?: string
}

const AdminSidebar = ({
  role = UserRole.ADMIN,
  permissions = [],
  homeHref = '/admin',
}: AdminSidebarProps) => {
  const filteredNavItems = useMemo(() => {
    return adminNavItems.filter((item) =>
      canAccessAdminNavSection(role, permissions, item.id),
    )
  }, [role, permissions])

  const canAccessSettings = useMemo(
    () => canAccessAdminNavSection(role, permissions, 'settings'),
    [role, permissions],
  )

  const canCreateMember = useMemo(
    () => hasPermissionInSet(role, permissions, AdminPermission.MEMBERS_CREATE),
    [role, permissions],
  )

  return (
    <Sidebar
      role={role}
      data={filteredNavItems}
      showSettings={canAccessSettings}
      canCreateMember={canCreateMember}
      homeHref={homeHref}
    />
  )
}

export default AdminSidebar
