'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Pencil, Plus } from 'lucide-react'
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
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  MAX_LEGACY_MEMBERSHIP_NUMBER_LENGTH,
  validateLegacyMembershipNumber,
} from '@/lib/domain/membership-number'
import { updateLegacyMembershipNumberAction } from '@/models/members/legacy-number-actions'

/**
 * UF-10: add, correct or remove a member's old membership number (staff with MEMBERS_CREATE).
 * The server validates again, keeps the number unique ignoring case and audits the change.
 */
export function LegacyMembershipNumberEditor({
  memberId,
  memberName,
  currentValue,
}: {
  memberId: string
  memberName: string
  currentValue: string | null
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState(currentValue ?? '')
  const [fieldError, setFieldError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  const onOpenChange = (next: boolean) => {
    if (pending) return
    setOpen(next)
    if (next) {
      setValue(currentValue ?? '')
      setFieldError(null)
      setFormError(null)
    }
  }

  const save = (raw: string | null) => {
    setFieldError(null)
    setFormError(null)
    const check = validateLegacyMembershipNumber(raw)
    if (!check.valid) {
      setFieldError(check.error)
      return
    }
    startTransition(async () => {
      const res = await updateLegacyMembershipNumberAction(memberId, check.value)
      if (!res.success) {
        const message = res.fieldErrors?.legacyMembershipNumber?.[0]
        if (message) setFieldError(message)
        else setFormError(res.error)
        return
      }
      setOpen(false)
      if (!res.data.changed) {
        toast.info('No change: the old membership number is the same.')
      } else if (res.data.current === null) {
        toast.success('Old membership number removed.')
      } else {
        toast.success('Old membership number saved.')
      }
      router.refresh()
    })
  }

  const hasValue = Boolean(currentValue)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button type='button' variant='ghost' size='sm' className='h-7 gap-1 px-2 text-xs'>
          {hasValue ? <Pencil className='h-3.5 w-3.5' aria-hidden /> : <Plus className='h-3.5 w-3.5' aria-hidden />}
          {hasValue ? 'Edit old number' : 'Add old number'}
        </Button>
      </DialogTrigger>
      <DialogContent mobileSheet className='sm:max-w-md'>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            save(value)
          }}
          className='flex min-h-0 flex-1 flex-col'
        >
          <DialogHeader>
            <DialogTitle>Old membership number</DialogTitle>
            <DialogDescription>
              The number {memberName} had in the society&apos;s earlier records. It is shown next to the new number
              and can be searched; copying and payment narrations always use the new number.
            </DialogDescription>
          </DialogHeader>

          <DialogBody className='space-y-4'>
            <div className='space-y-1.5'>
              <Label htmlFor='legacy-membership-number'>Old membership number</Label>
              <Input
                id='legacy-membership-number'
                value={value}
                onChange={(e) => setValue(e.target.value)}
                maxLength={MAX_LEGACY_MEMBERSHIP_NUMBER_LENGTH}
                autoComplete='off'
                className='text-base sm:text-sm'
                aria-invalid={fieldError ? true : undefined}
                aria-describedby={fieldError ? 'legacy-membership-number-error' : undefined}
                disabled={pending}
              />
              {fieldError ? (
                <p id='legacy-membership-number-error' role='alert' className='text-xs text-error'>
                  {fieldError}
                </p>
              ) : (
                <p className='text-xs text-muted-foreground'>Leave it empty and save to remove it.</p>
              )}
            </div>

            {formError ? (
              <p role='alert' className='text-xs text-error'>
                {formError}
              </p>
            ) : null}
          </DialogBody>

          <DialogFooter className='gap-2 sm:gap-2'>
            {hasValue ? (
              <Button
                type='button'
                variant='outline'
                className='sm:mr-auto'
                disabled={pending}
                onClick={() => save(null)}
              >
                Remove
              </Button>
            ) : null}
            <Button type='button' variant='ghost' disabled={pending} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type='submit' disabled={pending}>
              {pending ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export default LegacyMembershipNumberEditor
