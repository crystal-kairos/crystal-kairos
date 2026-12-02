import { auth } from '@/auth'
import { redirect } from 'next/navigation'
import { getAdminEAjoGroupDashboard } from '@/models/eajo/query'
import { AdminEAjoGroupDetailClient } from '@/components/admin/AdminEAjoGroupDetailClient'
import { getRecoveryCasesForProductQuery } from '@/models/recovery/query'
import { RecoveryCasesPanel } from '@/components/admin/RecoveryCaseClient'

interface Props {
  params: Promise<{ groupId: string }>
}

const EAjoGroupDetailPage = async ({ params }: Props) => {
  const { groupId } = await params

  const session = await auth()
  if (!session?.user) redirect('/login')
  if (session.user.role !== 'ADMIN' && session.user.role !== 'OWNER') redirect('/dashboard')

  const result = await getAdminEAjoGroupDashboard(groupId)
  if (!result.success || !result.data) redirect('/admin/eajo')

  const cases = await getRecoveryCasesForProductQuery({ eajoGroupId: groupId })
  return (
    <>
      <RecoveryCasesPanel cases={cases.success ? cases.data : []} />
      <AdminEAjoGroupDetailClient data={result.data} />
    </>
  )
}

export default EAjoGroupDetailPage
