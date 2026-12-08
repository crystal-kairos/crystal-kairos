'use client'

import { UserRole } from '@/generated/prisma/enums'
import Sidebar from './Sidebar'
import { userNavItems } from './data'

const UserSidebar = ({ homeHref }: { homeHref?: string }) => {
  return (
    <Sidebar
      role={UserRole.USER}
      data={userNavItems}
      homeHref={homeHref}
    />
  )
}

export default UserSidebar
