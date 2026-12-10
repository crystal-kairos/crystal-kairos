'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { ShieldAlert } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useStepUp } from '@/components/auth/StepUpDialog'
import {
  ACCOUNT_SECURITY_LABELS,
  ACCOUNT_SECURITY_OPERATIONS,
  MAX_ACCOUNT_ACTION_REASON_LENGTH,
  MIN_ACCOUNT_ACTION_REASON_LENGTH,
  validateAccountActionReason,
  type AccountSecurityOperation,
  type OperationCheck,
} from '@/lib/domain/account-security'
import { formatDateTime } from '@/lib/domain/format-date'
import { performAccountSecurityAction } from '@/models/auth/accountSecurityActions'

export interface AccountSecurityPanelStatus {
  isActive: boolean
  deactivatedAt: Date | string | null
  mfaEnabled: boolean
  mfaResetAt: Date | string | null
  lockedUntil: Date | string | null
  isLocked: boolean
  lastLoginAt: Date | string | null
  activeSessionCount: number
  activeTrustedDeviceCount: number
  checks: Record<AccountSecurityOperation, OperationCheck>
}

/**
 * OQ-42 / F-01: account-security controls for another user's account (member detail page and the
 * owner's staff page). Only the actions this staff member may take right now are shown; each asks
 * for a written reason and step-up, and the server re-checks everything.
 */
export function AccountSecurityPanel({
  userId,
  userName,
  status,
}: {
  userId: string
  userName: string
  status: AccountSecurityPanelStatus
}) {
  const router = useRouter()
  const { withStepUp, stepUpDialog } = useStepUp()
  const [operation, setOperation] = useState<AccountSecurityOperation | null>(null)
  const [reason, setReason] = useState('')
  const [fieldError, setFieldError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  const available = ACCOUNT_SECURITY_OPERATIONS.filter((op) => status.checks[op].allowed)
  const labels = operation ? ACCOUNT_SECURITY_LABELS[operation] : null

  const open = (op: AccountSecurityOperation) => {
    setOperation(op)
    setReason('')
    setFieldError(null)
    setFormError(null)
  }

  const onOpenChange = (next: boolean) => {
    if (pending) return
    if (!next) setOperation(null)
  }

  const submit = () => {
    if (!operation) return
    setFieldError(null)
    setFormError(null)
    const check = validateAccountActionReason(reason)
    if (!check.ok) {
      setFieldError(check.error)
      return
    }
    const op = operation
    startTransition(async () => {
      const res = await withStepUp(() =>
        performAccountSecurityAction({ userId, operation: op, reason: check.reason }),
      )
      if (!res.success) {
        const message = res.fieldErrors?.reason?.[0]
        if (message) setFieldError(message)
        else setFormError(res.error ?? 'The account could not be changed.')
        return
      }
      setOperation(null)
      toast.success(ACCOUNT_SECURITY_LABELS[op].done)
      router.refresh()
    })
  }

  const fieldId = `account-security-reason-${userId}`
  const trimmedLength = reason.trim().length

  return (
    <section
      aria-labelledby={`account-security-${userId}`}
      className='mb-6 rounded-xl border border-outline-variant/20 bg-surface-container-lowest p-4'
    >
      <h2
        id={`account-security-${userId}`}
        className='mb-3 flex items-center gap-2 text-sm font-bold text-primary'
      >
        <ShieldAlert className='h-4 w-4' aria-hidden />
        Account security
      </h2>

      <dl className='grid grid-cols-1 gap-x-6 gap-y-2 text-xs sm:grid-cols-2'>
        <StatusRow
          label='Account'
          value={
            status.isActive
              ? 'Active'
              : `Deactivated${status.deactivatedAt ? ` on ${formatDateTime(status.deactivatedAt)}` : ''}`
          }
          warn={!status.isActive}
        />
        <StatusRow
          label='Sign-in lock'
          value={status.isLocked ? `Locked until ${formatDateTime(status.lockedUntil)}` : 'Not locked'}
          warn={status.isLocked}
        />
        <StatusRow
          label='Two-step verification'
          value={
            status.mfaEnabled
              ? 'On'
              : `Off${status.mfaResetAt ? ` (reset on ${formatDateTime(status.mfaResetAt)})` : ''}`
          }
        />
        <StatusRow
          label='Signed in'
          value={
            status.activeSessionCount === 0
              ? 'Not signed in anywhere'
              : `${status.activeSessionCount} active session${status.activeSessionCount === 1 ? '' : 's'}` +
                (status.activeTrustedDeviceCount > 0
                  ? `, ${status.activeTrustedDeviceCount} trusted device${status.activeTrustedDeviceCount === 1 ? '' : 's'}`
                  : '')
          }
        />
        <StatusRow label='Last sign-in' value={formatDateTime(status.lastLoginAt, { fallback: 'Never' })} />
      </dl>

      {available.length > 0 ? (
        <div className='mt-4 flex flex-wrap gap-2'>
          {available.map((op) => (
            <Button
              key={op}
              type='button'
              size='sm'
              variant={ACCOUNT_SECURITY_LABELS[op].destructive ? 'destructive' : 'outline'}
              className='h-8 text-xs'
              onClick={() => open(op)}
            >
              {ACCOUNT_SECURITY_LABELS[op].button}
            </Button>
          ))}
        </div>
      ) : (
        <p className='mt-4 text-xs text-muted-foreground'>No account actions are available right now.</p>
      )}

      <Dialog open={operation !== null} onOpenChange={onOpenChange}>
        <DialogContent mobileSheet className='sm:max-w-md'>
          {labels ? (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                submit()
              }}
              className='flex min-h-0 flex-1 flex-col'
            >
              <DialogHeader>
                <DialogTitle>{labels.title}</DialogTitle>
                <DialogDescription>
                  {userName}: {labels.description} Your reason is recorded in the audit log.
                </DialogDescription>
              </DialogHeader>
              <DialogBody className='space-y-4'>
                <div className='space-y-1.5'>
                  <Label htmlFor={fieldId}>Reason</Label>
                  <Textarea
                    id={fieldId}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    maxLength={MAX_ACCOUNT_ACTION_REASON_LENGTH}
                    rows={3}
                    className='text-base sm:text-sm'
                    aria-invalid={fieldError ? true : undefined}
                    aria-describedby={`${fieldId}-hint`}
                    disabled={pending}
                  />
                  {fieldError ? (
                    <p id={`${fieldId}-hint`} role='alert' className='text-xs text-error'>
                      {fieldError}
                    </p>
                  ) : (
                    <p id={`${fieldId}-hint`} className='text-xs text-muted-foreground'>
                      {trimmedLength} / {MIN_ACCOUNT_ACTION_REASON_LENGTH} characters minimum. You will be asked to
                      confirm your identity.
                    </p>
                  )}
                </div>
                {formError ? (
                  <p role='alert' className='text-xs text-error'>
                    {formError}
                  </p>
                ) : null}
              </DialogBody>
              <DialogFooter className='gap-2 sm:gap-2'>
                <Button type='button' variant='ghost' onClick={() => onOpenChange(false)} disabled={pending}>
                  Cancel
                </Button>
                <Button
                  type='submit'
                  variant={labels.destructive ? 'destructive' : 'default'}
                  className={labels.destructive ? undefined : 'text-on-primary'}
                  disabled={pending || trimmedLength < MIN_ACCOUNT_ACTION_REASON_LENGTH}
                >
                  {pending ? 'Saving…' : labels.button}
                </Button>
              </DialogFooter>
            </form>
          ) : null}
        </DialogContent>
      </Dialog>
      {stepUpDialog}
    </section>
  )
}

function StatusRow({ label, value, warn = false }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className='flex flex-wrap gap-x-2'>
      <dt className='text-muted-foreground'>{label}:</dt>
      <dd className={warn ? 'font-semibold text-error' : 'font-medium text-on-surface'}>{value}</dd>
    </div>
  )
}
