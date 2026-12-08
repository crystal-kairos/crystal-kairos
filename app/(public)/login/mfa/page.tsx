import { Suspense } from 'react'
import { connection } from 'next/server'
import { Spinner } from '@/components/ui/spinner'
import { MfaChallengeForm } from '@/components/auth/MfaChallengeForm'
import { getTrustedDeviceDays } from '@/lib/services/trusted-device.service'

export default async function MfaChallengePage() {
  // The trusted-device option depends on a society setting, so render per request.
  await connection()
  const trustedDeviceDays = await getTrustedDeviceDays().catch(() => 0)

  return (
    <Suspense
      fallback={
        <div className='min-h-screen flex items-center justify-center p-6 bg-surface-container-lowest'>
          <Spinner />
        </div>
      }
    >
      <MfaChallengeForm trustedDeviceDays={trustedDeviceDays} />
    </Suspense>
  )
}
