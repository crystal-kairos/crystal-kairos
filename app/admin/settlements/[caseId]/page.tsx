import { notFound } from 'next/navigation'
import { getSettlementCaseQuery } from '@/models/settlements/query'
import { SettlementCaseClient } from '@/components/admin/SettlementCaseClient'

export const metadata = { title: 'Settlement case | Admin Dashboard' }

interface PageProps {
  params: Promise<{ caseId: string }>
}

export default async function AdminSettlementCasePage({ params }: PageProps) {
  const { caseId } = await params
  const res = await getSettlementCaseQuery(caseId)
  if (!res.success) {
    if (res.code === 'NOT_FOUND') notFound()
    return <div className="p-6 text-red-500">Failed to load the settlement case: {res.error}</div>
  }
  return <SettlementCaseClient data={res.data} />
}
