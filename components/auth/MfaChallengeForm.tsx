'use client'

import { useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { ShieldCheck, KeyRound, ArrowRight } from 'lucide-react'
import { toast } from 'sonner'
import { signOut } from 'next-auth/react'
import { verifyMfaChallengeAction } from '@/models/auth/mfaActions'
import { safeInternalPath } from '@/lib/authz/redirects'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Checkbox } from '@/components/ui/checkbox'

/**
 * MFA login challenge form (P1-07). UF-04: optional "don't ask on this device" for
 * `trustedDeviceDays` days (hidden when the owner set the option to 0).
 */
export function MfaChallengeForm({ trustedDeviceDays }: { trustedDeviceDays: number }) {
  const searchParams = useSearchParams()
  // Only same-origin paths are honoured; the user and session come from the server session.
  const callbackUrl = safeInternalPath(searchParams.get('callbackUrl'), '/')

  const [code, setCode] = useState('')
  const [loading, setLoading] = useState(false)
  const [useBackupCode, setUseBackupCode] = useState(false)
  const [trustDevice, setTrustDevice] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!code.trim()) {
      toast.error('Please enter your verification code.')
      return
    }

    setLoading(true)
    try {
      const result = await verifyMfaChallengeAction({
        code: code.trim(),
        trustDevice: trustedDeviceDays > 0 && trustDevice,
      })

      if (!result.success) {
        toast.error(result.error ?? 'Invalid verification code.')
        if (result.code === 'SESSION_REVOKED' || result.code === 'UNAUTHENTICATED') {
          await signOut({ callbackUrl: '/login' })
          return
        }
        setLoading(false)
        return
      }

      toast.success(
        result.data?.method === 'backup_code'
          ? 'Backup code accepted. Please generate new backup codes in Security Settings if needed.'
          : 'Authentication verified.',
      )
      if (trustDevice && trustedDeviceDays > 0 && !result.data?.deviceTrusted) {
        toast.warning('Signed in, but this device could not be remembered. You will be asked for a code next time.')
      }
      // Full navigation so the proxy re-reads the now-verified session.
      window.location.assign(callbackUrl)
    } catch {
      toast.error('An error occurred during verification.')
      setLoading(false)
    }
  }

  return (
    <div className='min-h-screen flex items-center justify-center p-6 bg-surface-container-lowest'>
      <div className='w-full max-w-md p-8 rounded-2xl bg-surface border border-outline-variant shadow-lg flex flex-col gap-6'>
        <div className='flex flex-col items-center text-center gap-2'>
          <div className='w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center text-primary'>
            <ShieldCheck className='w-6 h-6' />
          </div>
          <h2 className='text-2xl font-bold tracking-tight text-primary'>
            Two-Factor Authentication
          </h2>
          <p className='text-sm text-muted-foreground'>
            {useBackupCode
              ? 'Enter one of your 8-character single-use backup codes.'
              : 'Enter the 6-digit code from your authenticator application.'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className='flex flex-col gap-4'>
          <div>
            <label
              htmlFor='mfa-code'
              className='block text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-1'
            >
              {useBackupCode ? 'Backup Code' : 'Verification Code'}
            </label>
            <input
              id='mfa-code'
              type='text'
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder={useBackupCode ? 'XXXX-XXXX' : '123456'}
              maxLength={useBackupCode ? 16 : 8}
              autoFocus
              className='w-full px-4 py-3 text-center text-xl font-mono tracking-widest rounded-xl border border-input focus:outline-none focus:ring-2 focus:ring-primary bg-background'
            />
          </div>

          {trustedDeviceDays > 0 && (
            <div className='flex flex-col gap-1 rounded-xl border border-outline-variant bg-surface-container-low p-3'>
              <div className='flex items-start gap-2.5'>
                <Checkbox
                  id='mfa-trust-device'
                  checked={trustDevice}
                  onCheckedChange={(v) => setTrustDevice(v === true)}
                  className='mt-0.5'
                />
                <label htmlFor='mfa-trust-device' className='text-sm leading-snug cursor-pointer'>
                  Don&apos;t ask for a code on this device for {trustedDeviceDays}{' '}
                  {trustedDeviceDays === 1 ? 'day' : 'days'}
                </label>
              </div>
              <p className='pl-6.5 text-xs text-muted-foreground'>
                Don&apos;t tick this on a shared or public computer. You still need your password, and
                sensitive actions still ask for a code.
              </p>
            </div>
          )}

          <Button
            type='submit'
            variant='secondary'
            disabled={loading}
            className='w-full py-6 font-bold text-on-secondary rounded-xl'
          >
            {loading ? <Spinner /> : 'Verify code'}
            {!loading && <ArrowRight className='w-4 h-4 ml-2' />}
          </Button>

          <Button
            type='button'
            variant='ghost'
            onClick={() => {
              setUseBackupCode(!useBackupCode)
              setCode('')
            }}
            className='text-xs text-muted-foreground hover:text-foreground'
          >
            <KeyRound className='w-3.5 h-3.5 mr-1.5' />
            {useBackupCode
              ? 'Use authenticator app code instead'
              : 'Lost access to authenticator? Use a backup code'}
          </Button>

          <Button
            type='button'
            variant='link'
            onClick={() => signOut({ callbackUrl: '/login' })}
            className='text-xs text-muted-foreground'
          >
            Not you? Sign out
          </Button>
        </form>
      </div>
    </div>
  )
}
