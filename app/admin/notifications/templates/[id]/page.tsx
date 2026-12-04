import { notFound } from 'next/navigation'
import { requirePermission } from '@/lib/authz/guards'
import { AdminPermission } from '@/generated/prisma/enums'
import { getTemplateAction } from '@/models/notifications/templates'
import { EmailTemplateEditorClient } from '@/components/admin/notifications/EmailTemplateEditorClient'

export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ id: string }>
}

/** Email-template editor (P4-03), NOTIFICATIONS_MANAGE. */
export default async function EmailTemplateEditorPage({ params }: PageProps) {
  await requirePermission(AdminPermission.NOTIFICATIONS_MANAGE)
  const { id } = await params
  const res = await getTemplateAction({ id })
  if (!res.success) notFound()
  return (
    <div className='p-6 max-w-7xl mx-auto'>
      <EmailTemplateEditorClient key={`${res.data.id}:${res.data.currentVersion}`} initial={res.data} />
    </div>
  )
}
