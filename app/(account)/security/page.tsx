'use client'

import { useState, useEffect, Suspense } from 'react'
import Image from 'next/image'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { signOut, useSession } from 'next-auth/react'
import {
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  KeyRound,
  Trash2,
  AlertTriangle,
  RefreshCw,
  ArrowLeft,
  Copy,
  Download,
  MonitorSmartphone,
} from 'lucide-react'
import { toast } from 'sonner'
import {
  initiateMfaSetupAction,
  confirmMfaEnrollmentAction,
} from '@/models/auth/mfaActions'
import {
  getActiveSessionsAction,
  revokeSessionAction,
  revokeAllSessionsAction,
} from '@/models/auth/sessionActions'
import {
  getMyTrustedDevicesAction,
  revokeMyTrustedDeviceAction,
  revokeAllMyTrustedDevicesAction,
} from '@/models/auth/trustedDeviceActions'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { useStepUp } from '@/components/auth/StepUpDialog'
import { homePathFor } from '@/lib/authz/redirects'
import {
  BACKUP_CODES_WARNING,
  backupCodesClipboardText,
  backupCodesFileName,
  backupCodesFileText,
} from '@/lib/domain/backup-codes'

interface SessionItem {
  id: string
  createdAt: Date
  lastSeenAt: Date
  expiresAt: Date
  idleExpiresAt: Date
  userAgentLabel: string | null
  mfaVerifiedAt: Date | null
  isCurrent: boolean
}

interface TrustedDeviceItem {
  id: string
  label: string | null
  createdAt: Date
  lastUsedAt: Date | null
  expiresAt: Date
  isCurrent: boolean
}

function formatDateTime(value: Date | string): string {
  return new Date(value).toLocaleString('en-NG', {
    timeZone: 'Africa/Lagos',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** Saves the backup codes as a .txt file (built in memory; never stored in the URL or local storage). */
function downloadBackupCodes(codes: string[]) {
  const blob = new Blob([backupCodesFileText(codes)], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = backupCodesFileName()
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

function SecuritySettingsContent() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { data: session, update } = useSession()

  const [loadingSetup, setLoadingSetup] = useState(false)
  const [setupData, setSetupData] = useState<{
    secret: string
    uri: string
    qrCodeDataUrl: string
  } | null>(null)
  const [verificationCode, setVerificationCode] = useState('')
  const [enrolling, setEnrolling] = useState(false)
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null)

  const { withStepUp, stepUpDialog } = useStepUp()
  const mfaAlreadyEnabled = Boolean(
    (session?.user as { mfaEnabled?: boolean } | undefined)?.mfaEnabled,
  )

  const [sessions, setSessions] = useState<SessionItem[]>([])
  const [loadingSessions, setLoadingSessions] = useState(false)

  const [trustedDevices, setTrustedDevices] = useState<TrustedDeviceItem[]>([])
  const [trustedDeviceDays, setTrustedDeviceDays] = useState<number | null>(null)
  const [loadingDevices, setLoadingDevices] = useState(false)
  const [revokingDeviceId, setRevokingDeviceId] = useState<string | null>(null)

  const homePath = homePathFor(session?.user?.role, session?.user?.id)

  const loadTrustedDevices = async () => {
    setLoadingDevices(true)
    const res = await getMyTrustedDevicesAction()
    if (res.success && res.data) {
      setTrustedDevices(res.data.devices as unknown as TrustedDeviceItem[])
      setTrustedDeviceDays(res.data.days)
    }
    setLoadingDevices(false)
  }

  const loadSessions = async () => {
    setLoadingSessions(true)
    const res = await getActiveSessionsAction()
    if (res.success && res.data) {
      setSessions(res.data as unknown as SessionItem[])
    }
    setLoadingSessions(false)
  }

  useEffect(() => {
    let ignore = false
    async function init() {
      setLoadingSessions(true)
      setLoadingDevices(true)
      const [res, devicesRes] = await Promise.all([
        getActiveSessionsAction(),
        getMyTrustedDevicesAction(),
      ])
      if (!ignore) {
        if (res.success && res.data) {
          setSessions(res.data as unknown as SessionItem[])
        }
        if (devicesRes.success && devicesRes.data) {
          setTrustedDevices(devicesRes.data.devices as unknown as TrustedDeviceItem[])
          setTrustedDeviceDays(devicesRes.data.days)
        }
        setLoadingSessions(false)
        setLoadingDevices(false)
      }
    }
    void init()
    return () => {
      ignore = true
    }
  }, [])

  const handleStartSetup = async () => {
    setLoadingSetup(true)
    // Replacing an existing authenticator requires step-up (P1-07).
    const res = await withStepUp(() => initiateMfaSetupAction())
    if (res.success && res.data) {
      setSetupData(res.data)
    } else if (res.code !== 'STEP_UP_REQUIRED') {
      toast.error(res.error ?? 'Failed to start MFA setup.')
    }
    setLoadingSetup(false)
  }

  const handleConfirmEnrollment = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!setupData || !verificationCode.trim()) {
      toast.error('Please enter the 6-digit code from your authenticator app.')
      return
    }

    setEnrolling(true)
    const res = await withStepUp(() =>
      confirmMfaEnrollmentAction({
        secret: setupData.secret,
        token: verificationCode.trim(),
      }),
    )

    if (res.success && res.data) {
      toast.success('MFA successfully enabled!')
      setBackupCodes(res.data.backupCodes)
      setSetupData(null)
      loadSessions()
      // New backup codes revoke every trusted device (UF-04).
      loadTrustedDevices()
      void update({ mfaEnabled: true })
    } else {
      toast.error(res.error ?? 'Failed to verify authenticator code.')
    }
    setEnrolling(false)
  }

  const handleAcknowledgeBackupCodes = async () => {
    setBackupCodes(null)
    await update({ mfaEnabled: true })
    const callbackUrl = searchParams.get('callbackUrl')
    const role = session?.user?.role
    const uid = session?.user?.id

    if (callbackUrl && !callbackUrl.startsWith('/security')) {
      router.replace(callbackUrl)
    } else if (role === 'ADMIN' || role === 'OWNER') {
      router.replace('/admin')
    } else if (role === 'USER' && uid) {
      router.replace(`/dashboard/${uid}`)
    } else {
      router.replace('/dashboard')
    }
  }

  const handleRevokeSession = async (sid: string) => {
    const res = await revokeSessionAction(sid)
    if (res.success) {
      toast.success('Session revoked.')
      loadSessions()
    } else {
      toast.error(res.error ?? 'Failed to revoke session.')
    }
  }

  const handleCopyBackupCodes = async () => {
    if (!backupCodes) return
    try {
      await navigator.clipboard.writeText(backupCodesClipboardText(backupCodes))
      toast.success('Copied')
    } catch {
      toast.error('Could not copy. Select the codes and copy them by hand, or download the file.')
    }
  }

  const handleRevokeTrustedDevice = async (id: string) => {
    setRevokingDeviceId(id)
    const res = await revokeMyTrustedDeviceAction(id)
    if (res.success) {
      toast.success('Device revoked. It will ask for a code at the next sign-in.')
    } else {
      toast.error(res.error ?? 'Failed to revoke the device.')
    }
    setRevokingDeviceId(null)
    loadTrustedDevices()
  }

  const handleRevokeAllTrustedDevices = async () => {
    if (!confirm('Every trusted device will ask for a code at the next sign-in. Continue?')) {
      return
    }
    const res = await revokeAllMyTrustedDevicesAction()
    if (res.success) {
      toast.success('All trusted devices revoked.')
    } else {
      toast.error(res.error ?? 'Failed to revoke trusted devices.')
    }
    loadTrustedDevices()
  }

  const handleRevokeAllSessions = async () => {
    if (
      !confirm(
        'This signs out every session, including this one, and forgets all trusted devices. Continue?',
      )
    ) {
      return
    }
    const res = await revokeAllSessionsAction()
    if (res.success) {
      toast.success('All sessions revoked. Please sign in again.')
      await signOut({ callbackUrl: '/login' })
    } else {
      toast.error(res.error ?? 'Failed to revoke all sessions.')
    }
  }

  return (
    <div className='max-w-4xl mx-auto px-4 py-6 sm:p-6 flex flex-col gap-6 sm:gap-8'>
      {stepUpDialog}
      <div>
        {/* No prefetch: before MFA is enrolled the proxy redirects /admin back here, and a
            prefetched redirect would be reused by the navigation after enrolment. */}
        <Link
          href={homePath}
          prefetch={false}
          className='inline-flex items-center gap-1.5 text-sm font-medium text-primary hover:underline mb-3'
        >
          <ArrowLeft className='w-4 h-4' />
          Back to dashboard
        </Link>
        <h1 className='text-2xl sm:text-3xl font-bold tracking-tight text-foreground'>
          Account Security & MFA
        </h1>
        <p className='text-muted-foreground text-sm mt-1'>
          Manage two-factor authentication, backup codes, trusted devices and active sessions.
        </p>
      </div>

      {/* MFA Enrolment Card */}
      <div className='p-4 sm:p-6 rounded-2xl bg-surface border border-outline-variant shadow-sm flex flex-col gap-6'>
        <div className='flex flex-wrap items-start justify-between gap-3'>
          <div className='flex items-center gap-3'>
            <div className='w-10 h-10 shrink-0 rounded-xl bg-primary/10 flex items-center justify-center text-primary'>
              <Smartphone className='w-5 h-5' />
            </div>
            <div>
              <h2 className='text-lg font-bold'>Two-Factor Authentication (TOTP)</h2>
              <p className='text-xs text-muted-foreground'>
                Requires Google Authenticator, 1Password, or compatible TOTP app.
              </p>
            </div>
          </div>
          {!setupData && !backupCodes && (
            <Button
              onClick={handleStartSetup}
              disabled={loadingSetup}
              variant='secondary'
            >
              {loadingSetup ? <Spinner /> : mfaAlreadyEnabled ? 'Replace authenticator' : 'Configure MFA'}
            </Button>
          )}
        </div>

        {setupData && (
          <div className='p-4 sm:p-6 rounded-xl bg-surface-container-low border border-outline-variant flex flex-col md:flex-row gap-6 items-center'>
            <div className='p-2 bg-white rounded-lg shadow-sm'>
              <Image
                src={setupData.qrCodeDataUrl}
                alt='TOTP QR Code'
                width={192}
                height={192}
                className='w-48 h-48'
                unoptimized
              />
            </div>
            <div className='flex flex-col gap-4 flex-1'>
              <div>
                <h3 className='font-bold text-sm'>1. Scan QR Code</h3>
                <p className='text-xs text-muted-foreground mt-0.5'>
                  Open your authenticator app and scan this QR code, or manually enter the key below:
                </p>
                <code className='block mt-2 p-2 rounded bg-background border text-xs font-mono select-all break-all'>
                  {setupData.secret}
                </code>
              </div>

              <form onSubmit={handleConfirmEnrollment} className='flex flex-col gap-2'>
                <h3 className='font-bold text-sm'>2. Enter 6-digit Code</h3>
                <div className='flex flex-wrap gap-2'>
                  <input
                    type='text'
                    value={verificationCode}
                    onChange={(e) => setVerificationCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder='123456'
                    inputMode='numeric'
                    autoComplete='one-time-code'
                    maxLength={6}
                    autoFocus
                    className='w-32 px-3 py-2 text-center font-mono text-lg rounded-lg border border-input bg-background'
                  />
                  <Button type='submit' variant='secondary' disabled={enrolling}>
                    {enrolling ? <Spinner /> : 'Activate MFA'}
                  </Button>
                  <Button
                    type='button'
                    variant='ghost'
                    onClick={() => setSetupData(null)}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            </div>
          </div>
        )}

        {backupCodes && (
          <div className='p-4 sm:p-6 rounded-xl bg-amber-500/10 border border-amber-500/30 flex flex-col gap-4'>
            <div className='flex items-center gap-2 text-amber-600 dark:text-amber-400 font-bold'>
              <AlertTriangle className='w-5 h-5' />
              <span>Save Your Emergency Backup Codes</span>
            </div>
            <p className='text-xs text-muted-foreground'>
              Store these codes in a safe place. Each code can be used once if you lose access to your authenticator app.
              {' '}
              {BACKUP_CODES_WARNING}
            </p>
            <div className='grid grid-cols-2 sm:grid-cols-5 gap-2 font-mono text-sm bg-background p-4 rounded-lg border'>
              {backupCodes.map((code, idx) => (
                <div key={idx} className='p-1.5 text-center bg-muted/40 rounded select-all'>
                  {code}
                </div>
              ))}
            </div>
            <div className='flex flex-wrap gap-2'>
              <Button variant='outline' size='sm' onClick={handleCopyBackupCodes}>
                <Copy className='w-3.5 h-3.5 mr-1.5' />
                Copy all
              </Button>
              <Button variant='outline' size='sm' onClick={() => downloadBackupCodes(backupCodes)}>
                <Download className='w-3.5 h-3.5 mr-1.5' />
                Download .txt
              </Button>
              <Button
                variant='secondary'
                size='sm'
                onClick={handleAcknowledgeBackupCodes}
              >
                I have saved these codes
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Trusted Devices Card (UF-04) */}
      {(mfaAlreadyEnabled || trustedDevices.length > 0) && (
        <div className='p-4 sm:p-6 rounded-2xl bg-surface border border-outline-variant shadow-sm flex flex-col gap-6'>
          <div className='flex flex-wrap items-center justify-between gap-3'>
            <div className='flex items-center gap-3'>
              <div className='w-10 h-10 shrink-0 rounded-xl bg-primary/10 flex items-center justify-center text-primary'>
                <MonitorSmartphone className='w-5 h-5' />
              </div>
              <div>
                <h2 className='text-lg font-bold'>Trusted devices</h2>
                <p className='text-xs text-muted-foreground'>
                  {trustedDeviceDays === 0
                    ? 'Skipping the code on a device is turned off for the society.'
                    : `Browsers where you chose "don't ask for a code"${
                        trustedDeviceDays ? ` (for ${trustedDeviceDays} days)` : ''
                      }. Sensitive actions still ask for a code.`}
                </p>
              </div>
            </div>
            {trustedDevices.length > 0 && (
              <Button variant='destructive' size='sm' onClick={handleRevokeAllTrustedDevices}>
                <ShieldAlert className='w-3.5 h-3.5 mr-1.5' />
                Revoke all
              </Button>
            )}
          </div>

          <div className='divide-y border rounded-xl overflow-hidden'>
            {loadingDevices && trustedDevices.length === 0 && (
              <div className='p-6 flex justify-center'>
                <Spinner />
              </div>
            )}
            {!loadingDevices && trustedDevices.length === 0 && (
              <div className='p-6 text-center text-sm text-muted-foreground'>
                No trusted devices. Every sign-in asks for a code.
              </div>
            )}
            {trustedDevices.map((d) => (
              <div
                key={d.id}
                className='p-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between bg-surface-container-lowest'
              >
                <div className='flex flex-col gap-1 min-w-0'>
                  <div className='flex flex-wrap items-center gap-2'>
                    <span className='font-medium text-sm'>{d.label || 'Unknown browser'}</span>
                    {d.isCurrent && (
                      <span className='text-xs bg-emerald-500/10 text-emerald-600 px-2 py-0.5 rounded-full font-semibold'>
                        This device
                      </span>
                    )}
                  </div>
                  <div className='text-xs text-muted-foreground flex flex-wrap gap-x-4 gap-y-0.5'>
                    <span>Added: {formatDateTime(d.createdAt)}</span>
                    <span>Last used: {d.lastUsedAt ? formatDateTime(d.lastUsedAt) : 'Not yet'}</span>
                    <span>Expires: {formatDateTime(d.expiresAt)}</span>
                  </div>
                </div>
                <Button
                  size='sm'
                  variant='ghost'
                  onClick={() => handleRevokeTrustedDevice(d.id)}
                  disabled={revokingDeviceId === d.id}
                  className='self-start sm:self-auto text-destructive hover:bg-destructive/10'
                >
                  {revokingDeviceId === d.id ? <Spinner /> : <Trash2 className='w-4 h-4 mr-1' />} Revoke
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Active Sessions Card */}
      <div className='p-4 sm:p-6 rounded-2xl bg-surface border border-outline-variant shadow-sm flex flex-col gap-6'>
        <div className='flex flex-wrap items-center justify-between gap-3'>
          <div className='flex items-center gap-3'>
            <div className='w-10 h-10 shrink-0 rounded-xl bg-primary/10 flex items-center justify-center text-primary'>
              <KeyRound className='w-5 h-5' />
            </div>
            <div>
              <h2 className='text-lg font-bold'>Active Sessions</h2>
              <p className='text-xs text-muted-foreground'>
                Revocable database-backed sessions with idle and absolute timeouts.
              </p>
            </div>
          </div>
          <div className='flex gap-2'>
            <Button
              variant='outline'
              size='sm'
              onClick={loadSessions}
              disabled={loadingSessions}
            >
              <RefreshCw className={`w-3.5 h-3.5 mr-1.5 ${loadingSessions ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
            <Button
              variant='destructive'
              size='sm'
              onClick={handleRevokeAllSessions}
            >
              <ShieldAlert className='w-3.5 h-3.5 mr-1.5' />
              Revoke all sessions
            </Button>
          </div>
        </div>

        <div className='divide-y border rounded-xl overflow-hidden'>
          {sessions.length === 0 && !loadingSessions && (
            <div className='p-6 text-center text-sm text-muted-foreground'>
              No active sessions found.
            </div>
          )}

          {sessions.map((s) => (
            <div
              key={s.id}
              className='p-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between bg-surface-container-lowest'
            >
              <div className='flex flex-col gap-1 min-w-0'>
                <div className='flex flex-wrap items-center gap-2'>
                  <span className='font-medium text-sm'>
                    {s.userAgentLabel || 'Web Browser Session'}
                  </span>
                  {s.isCurrent && (
                    <span className='text-xs bg-emerald-500/10 text-emerald-600 px-2 py-0.5 rounded-full font-semibold'>
                      Current Session
                    </span>
                  )}
                  {s.mfaVerifiedAt && (
                    <span className='text-xs bg-primary/10 text-primary px-2 py-0.5 rounded-full font-semibold flex items-center gap-1'>
                      <ShieldCheck className='w-3 h-3' /> MFA Verified
                    </span>
                  )}
                </div>
                <div className='text-xs text-muted-foreground flex flex-wrap gap-x-4 gap-y-0.5'>
                  <span>Started: {formatDateTime(s.createdAt)}</span>
                  <span>Last active: {formatDateTime(s.lastSeenAt)}</span>
                </div>
              </div>

              {!s.isCurrent && (
                <Button
                  size='sm'
                  variant='ghost'
                  onClick={() => handleRevokeSession(s.id)}
                  className='self-start sm:self-auto text-destructive hover:bg-destructive/10'
                >
                  <Trash2 className='w-4 h-4 mr-1' /> Revoke
                </Button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

export default function SecuritySettingsPage() {
  return (
    <Suspense fallback={null}>
      <SecuritySettingsContent />
    </Suspense>
  )
}

