import { MemberDetails } from '@/types/members.interface'
import PersonalInfo from './PersonalInfo'
import BankInfo, { type BankNamePolicyView } from './BankInfo'
import NextOfKinInfo from './NextOfKinInfo'
import Rejection from './Rejection'

const Details = ({
  personalInfo,
  bankInfo,
  nextOfKinInfo,
  rejectionReason,
  isRejected,
  hasPendingBankChange = false,
  hasPendingNokChange = false,
  bankNamePolicy,
}: {
  personalInfo: MemberDetails['personalInfo']
  bankInfo: MemberDetails['bankInfo'][]
  nextOfKinInfo: MemberDetails['nextOfKinInfo']
  rejectionReason: string
  isRejected: boolean
  hasPendingBankChange?: boolean
  hasPendingNokChange?: boolean
  bankNamePolicy?: BankNamePolicyView
}) => {
  return (
    <div className='grid grid-cols-1 gap-4 lg:grid-cols-[2fr_1fr]'>
      <div className='flex flex-col gap-8'>
        <PersonalInfo data={personalInfo} />
        <BankInfo data={bankInfo} hasPendingChange={hasPendingBankChange} namePolicy={bankNamePolicy} />
      </div>
      <div className='grid grid-cols-1 gap-4 sm:grid-cols-2 lg:flex lg:flex-col'>
        <NextOfKinInfo
          data={nextOfKinInfo}
          hasPendingChange={hasPendingNokChange}
        />
        {isRejected && rejectionReason.trim() && (
          <Rejection reason={rejectionReason} />
        )}
      </div>
    </div>
  )
}

export default Details
