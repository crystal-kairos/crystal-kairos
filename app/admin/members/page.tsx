import MembersData from '@/components/admin/MembersData'
import { Suspense } from 'react'
import PageLoading from '@/components/layout/PageLoading'

const MembersPage = async () => {
  return (
    <div className='container mx-auto py-10 mb-10'>
      <Suspense fallback={<PageLoading />}>
        <MembersData />
      </Suspense>
    </div>
  )
}

export default MembersPage
