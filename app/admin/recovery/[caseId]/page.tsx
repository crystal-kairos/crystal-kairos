import { notFound } from 'next/navigation'
import { getRecoveryCaseQuery } from '@/models/recovery/query'
import { RecoveryCaseClient } from '@/components/admin/RecoveryCaseClient'

export const metadata = { title: 'Recovery case | Admin Dashboard' }

interface PageProps {
  params: Promise<{ caseId: string }>
}

export default async function AdminRecoveryCasePage({ params }: PageProps) {
  const { caseId } = await params
  const res = await getRecoveryCaseQuery(caseId)
  if (!res.success) {
    if (res.code === 'NOT_FOUND') notFound()
    return <div className="p-6 text-red-500">Failed to load the recovery case: {res.error}</div>
  }
  return <RecoveryCaseClient data={res.data} />
}
