'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { ShieldCheck } from 'lucide-react'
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
  DialogTrigger,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { useStepUp } from '@/components/auth/StepUpDialog'
import {
  MAX_NAME_OVERRIDE_REASON_LENGTH,
  MIN_NAME_OVERRIDE_REASON_LENGTH,
  validateNameOverrideReason,
} from '@/lib/domain/bank-name-policy'
import { overrideBankAccountNamePolicyAction } from '@/models/members/actions'

/**
 * UF-09 (review): staff accept a member's bank account whose name fails the bank name policy.
 * A written reason (at least 10 characters) and step-up are required; the server re-checks both,
 * marks the account overridden and audits `BANK.NAME_POLICY_OVERRIDDEN` (no full account number).
 */
export function BankNameOverrideDialog({
  memberId,
  memberName,
  bankAccountId,
  bankName,
  accountName,
  policyLabel,
}: {
  memberId: string
  memberName: string
  bankAccountId: string
  bankName: string
  accountName: string
  policyLabel: string
}) {
  const router = useRouter()
  const { withStepUp, stepUpDialog } = useStepUp()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [fieldError, setFieldError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  const onOpenChange = (next: boolean) => {
    if (pending) return
    setOpen(next)
    if (next) {
      setReason('')
      setFieldError(null)
      setFormError(null)
    }
  }

  const submit = () => {
    setFieldError(null)
    setFormError(null)
    const check = validateNameOverrideReason(reason)
    if (!check.ok) {
      setFieldError(check.error)
      return
    }
    startTransition(async () => {
      const res = await withStepUp(() =>
        overrideBankAccountNamePolicyAction(memberId, bankAccountId, check.reason),
      )
      if (!res.success) {
        const message = res.fieldErrors?.reason?.[0]
        if (message) setFieldError(message)
        else setFormError(res.error ?? 'The override could not be saved.')
        return
      }
      setOpen(false)
      toast.success('Bank account accepted. The override is recorded in the audit log.')
      router.refresh()
    })
  }

  const trimmedLength = reason.trim().length
  const fieldId = `bank-name-override-${bankAccountId}`

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogTrigger asChild>
          <Button type='button' variant='outline' size='sm' className='h-8 gap-1.5 text-xs'>
            <ShieldCheck className='h-3.5 w-3.5' aria-hidden />
            Accept this account
          </Button>
        </DialogTrigger>
        <DialogContent mobileSheet className='sm:max-w-md'>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              submit()
            }}
            className='flex min-h-0 flex-1 flex-col'
          >
            <DialogHeader>
              <DialogTitle>Accept a non-matching bank account</DialogTitle>
              <DialogDescription>
                The name on this {bankName} account ({accountName}) does not match {memberName} under the{' '}
                {policyLabel.toLowerCase()} bank name policy. Accept it only if you have checked that it belongs
                to the member. Your reason is recorded in the audit log.
              </DialogDescription>
            </DialogHeader>

            <DialogBody className='space-y-4'>
              <div className='space-y-1.5'>
                <Label htmlFor={fieldId}>Reason</Label>
                <Textarea
                  id={fieldId}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  maxLength={MAX_NAME_OVERRIDE_REASON_LENGTH}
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
                    {trimmedLength} / {MIN_NAME_OVERRIDE_REASON_LENGTH} characters minimum. You will be asked to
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
                className='text-on-primary'
                disabled={pending || trimmedLength < MIN_NAME_OVERRIDE_REASON_LENGTH}
              >
                {pending ? 'Saving…' : 'Accept account'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {stepUpDialog}
    </>
  )
}
