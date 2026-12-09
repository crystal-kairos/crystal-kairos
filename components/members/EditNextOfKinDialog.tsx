'use client'

import React, { useEffect, useRef, useState } from 'react'
import { useForm, Controller, useWatch } from 'react-hook-form'
import { z } from 'zod'
import { nextOfKinSchema } from '@/schema/auth.schema'
import { standardSchemaResolver } from '@hookform/resolvers/standard-schema'
import { Relationship } from '@/generated/prisma/enums'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '../ui/dialog'
import { Button } from '../ui/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '../ui/field'
import { Input } from '../ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../ui/select'
import { Textarea } from '../ui/textarea'
import {
  requestNextOfKinChangeAction,
  resolveNextOfKinAccountNameAction,
} from '@/models/members/profile-change-actions'
import { toast } from 'sonner'
import { AlertTriangle, Loader2, Pencil, ShieldAlert, ShieldCheck } from 'lucide-react'
import banksList from '@/data/bank-list.json'
import { BankSelectCombobox } from '@/components/banking/BankSelectCombobox'
import type { Bank } from '@/lib/banking/provider'
import {
  NEXT_OF_KIN_NAME_WARNING,
  nextOfKinFormValue,
  nextOfKinNameSharesToken,
} from '@/lib/domain/next-of-kin'

type NextOfKinFormValues = z.infer<typeof nextOfKinSchema>

const BANKS: Bank[] = (banksList as Bank[])
  .filter((bank) => bank.active !== false)
  .sort((a, b) => a.name.localeCompare(b.name))

const lookupKey = (bankCode?: string, accountNumber?: string) =>
  `${bankCode ?? ''}:${accountNumber ?? ''}`

/** The bank-list entry for a stored bank name (records keep the name only). */
function findBankByName(name: string): Bank | undefined {
  const clean = name.trim().toLowerCase()
  return clean ? BANKS.find((b) => b.name.toLowerCase() === clean) : undefined
}

/** Default form values; legacy `'Not Specified'` placeholders become empty fields (UF-13). */
function toDefaults(values?: Partial<NextOfKinFormValues> | null): NextOfKinFormValues {
  const bank = findBankByName(nextOfKinFormValue(values?.bankName))
  const accountNumber = nextOfKinFormValue(values?.accountNumber)
  const hasAccount = Boolean(bank) && /^\d{10}$/.test(accountNumber)
  return {
    name: values?.name || '',
    phoneNumber: values?.phoneNumber || '',
    relationship: values?.relationship || Relationship.SPOUSE,
    occupation: nextOfKinFormValue(values?.occupation),
    address: nextOfKinFormValue(values?.address),
    bankCode: bank?.code ?? '',
    bankName: bank?.name ?? '',
    accountNumber: hasAccount ? accountNumber : '',
    // A stored name is kept only with a bank from the list; it is looked up again on submit.
    accountName: hasAccount ? nextOfKinFormValue(values?.accountName) : '',
  }
}

interface EditNextOfKinDialogProps {
  userId: string
  defaultValues?: Partial<NextOfKinFormValues> | null
  onSuccess?: () => void
  isPendingReview?: boolean
}

export const EditNextOfKinDialog = ({
  userId,
  defaultValues,
  onSuccess,
  isPendingReview = false,
}: EditNextOfKinDialogProps) => {
  const [open, setOpen] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)

  const { control, handleSubmit, setValue, getValues } = useForm<NextOfKinFormValues>({
    resolver: standardSchemaResolver(nextOfKinSchema),
    mode: 'onChange',
    defaultValues: toDefaults(defaultValues),
  })

  const [isResolving, setIsResolving] = useState(false)
  const [lookupError, setLookupError] = useState<string | null>(null)

  const kinName = useWatch({ control, name: 'name' })
  const bankCode = useWatch({ control, name: 'bankCode' })
  const bankName = useWatch({ control, name: 'bankName' })
  const accountNumber = useWatch({ control, name: 'accountNumber' })
  const accountName = useWatch({ control, name: 'accountName' })

  // UF-13: the account name is looked up with the bank (bank + 10 digits) and cannot be typed.
  const lastLookup = useRef<string | null>(
    accountName ? lookupKey(bankCode, accountNumber) : null,
  )
  const requestId = useRef(0)
  const key = lookupKey(bankCode, accountNumber?.trim())
  const ready = open && Boolean(bankCode) && /^\d{10}$/.test(accountNumber?.trim() ?? '')

  useEffect(() => {
    if (!ready || lastLookup.current === key) return
    lastLookup.current = key
    const id = ++requestId.current

    const lookup = async () => {
      setIsResolving(true)
      setLookupError(null)
      const res = await resolveNextOfKinAccountNameAction({
        bankCode: bankCode ?? '',
        accountNumber: accountNumber?.trim() ?? '',
        nextOfKinName: getValues('name')?.trim() || undefined,
      })
      if (id !== requestId.current) return
      setIsResolving(false)
      if (res.success) {
        setValue('accountName', res.accountName, { shouldValidate: true })
      } else {
        setValue('accountName', '', { shouldValidate: false })
        setLookupError(res.error ?? 'We could not look up this account.')
        lastLookup.current = null
      }
    }

    void lookup()
  }, [ready, key, bankCode, accountNumber, getValues, setValue])

  // Warning only (OQ-41): the account belongs to the next of kin, so no name-match rule applies.
  const showNameWarning =
    Boolean(accountName) && !isResolving && !nextOfKinNameSharesToken(kinName, accountName)

  const onSubmit = async (data: NextOfKinFormValues) => {
    setIsSubmitting(true)
    const result = await requestNextOfKinChangeAction(userId, data)
    setIsSubmitting(false)

    if (result.success) {
      toast.success(
        'Next of Kin update request submitted. An administrator will review your changes before they take effect.',
      )
      setOpen(false)
      if (onSuccess) onSuccess()
    } else {
      toast.error(result.error || 'Failed to submit update request.')
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          variant='outline'
          size='sm'
          className='cursor-pointer flex items-center gap-1.5'
        >
          <Pencil className='w-3.5 h-3.5' />
          <span>
            {isPendingReview ? 'Modify Pending Request' : 'Edit Next of Kin'}
          </span>
        </Button>
      </DialogTrigger>
      <DialogContent className='max-w-lg max-h-[90vh] overflow-y-auto rounded-md'>
        <DialogHeader>
          <DialogTitle className='font-semibold text-lg flex items-center gap-2'>
            <span>Update Next of Kin</span>
          </DialogTitle>
          <DialogDescription className='text-muted-foreground text-sm'>
            Enter updated contact details and payout routing options. To protect
            your cooperative assets, changes to Next of Kin require
            administrator approval before becoming active.
          </DialogDescription>
        </DialogHeader>

        {isPendingReview && (
          <div className='bg-amber-500/10 border border-amber-500/30 text-amber-700 dark:text-amber-400 p-3 rounded text-xs flex items-center gap-2'>
            <ShieldAlert className='w-4 h-4 shrink-0' />
            <span>
              You currently have an update request under review. Submitting a
              new change will replace your previous pending request.
            </span>
          </div>
        )}

        <form
          onSubmit={handleSubmit(onSubmit)}
          className='flex flex-col gap-4 py-4'
        >
          <div className='grid grid-cols-1 sm:grid-cols-2 gap-4'>
            <Controller
              control={control}
              name='name'
              render={({ field, fieldState }) => (
                <Field>
                  <FieldLabel htmlFor='nok-name'>Full Name</FieldLabel>
                  <Input
                    {...field}
                    id='nok-name'
                    placeholder='e.g. Mary Doe'
                    className='rounded-sm'
                  />
                  {fieldState.invalid && (
                    <FieldError errors={[fieldState.error]} />
                  )}
                </Field>
              )}
            />

            <Controller
              control={control}
              name='phoneNumber'
              render={({ field, fieldState }) => (
                <Field>
                  <FieldLabel htmlFor='nok-phone'>Phone Number</FieldLabel>
                  <Input
                    {...field}
                    id='nok-phone'
                    placeholder='e.g. +2348000000000'
                    className='rounded-sm'
                  />
                  {fieldState.invalid && (
                    <FieldError errors={[fieldState.error]} />
                  )}
                </Field>
              )}
            />

            <Controller
              control={control}
              name='relationship'
              render={({ field, fieldState }) => (
                <Field>
                  <FieldLabel htmlFor='nok-relationship'>
                    Relationship
                  </FieldLabel>
                  <Select onValueChange={field.onChange} value={field.value}>
                    <SelectTrigger id='nok-relationship' className='rounded-sm'>
                      <SelectValue placeholder='Select relationship' />
                    </SelectTrigger>
                    <SelectContent className='rounded-sm'>
                      {Object.values(Relationship).map((rel) => (
                        <SelectItem
                          key={rel}
                          value={rel}
                          className='capitalize'
                        >
                          {rel.toLowerCase()}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {fieldState.invalid && (
                    <FieldError errors={[fieldState.error]} />
                  )}
                </Field>
              )}
            />

            <Controller
              control={control}
              name='occupation'
              render={({ field, fieldState }) => (
                <Field>
                  <FieldLabel htmlFor='nok-occupation'>Occupation</FieldLabel>
                  <Input
                    {...field}
                    id='nok-occupation'
                    placeholder='e.g. Business Owner'
                    className='rounded-sm'
                  />
                  {fieldState.invalid && (
                    <FieldError errors={[fieldState.error]} />
                  )}
                </Field>
              )}
            />
          </div>

          <Controller
            control={control}
            name='address'
            render={({ field, fieldState }) => (
              <Field>
                <FieldLabel htmlFor='nok-address'>
                  Residential Address
                </FieldLabel>
                <Textarea
                  {...field}
                  id='nok-address'
                  placeholder='Residential Address'
                  className='rounded-sm min-h-15'
                />
                {fieldState.invalid && (
                  <FieldError errors={[fieldState.error]} />
                )}
              </Field>
            )}
          />

          <div className='border-t border-outline-variant/30 pt-4 flex flex-col gap-3'>
            <h4 className='font-semibold text-sm'>
              Next of kin&apos;s bank account
            </h4>

            <div className='grid grid-cols-1 sm:grid-cols-2 gap-4'>
              <Controller
                control={control}
                name='bankCode'
                render={({ fieldState }) => (
                  <Field>
                    <FieldLabel htmlFor='nok-bank'>Bank</FieldLabel>
                    <BankSelectCombobox
                      id='nok-bank'
                      banks={BANKS}
                      selectedBankCode={bankCode}
                      selectedBankName={bankName}
                      placeholder='Select or search the bank'
                      className='h-9 text-sm bg-input'
                      onSelectBank={(bank) => {
                        setValue('bankCode', bank.code, { shouldValidate: true })
                        setValue('bankName', bank.name, { shouldValidate: true })
                        setValue('accountName', '')
                        setLookupError(null)
                      }}
                    />
                    {fieldState.invalid && (
                      <FieldError errors={[fieldState.error]} />
                    )}
                  </Field>
                )}
              />

              <Controller
                control={control}
                name='accountNumber'
                render={({ field, fieldState }) => (
                  <Field>
                    <FieldLabel htmlFor='nok-account-num'>
                      Account number
                    </FieldLabel>
                    <div className='relative'>
                      <Input
                        {...field}
                        id='nok-account-num'
                        inputMode='numeric'
                        autoComplete='off'
                        maxLength={10}
                        placeholder='10-digit number'
                        className='rounded-sm font-mono tracking-wider pr-9'
                        onChange={(e) => {
                          const digits = e.target.value.replace(/\D/g, '').slice(0, 10)
                          field.onChange(digits)
                          if (digits !== accountNumber) {
                            setValue('accountName', '')
                            setLookupError(null)
                          }
                        }}
                      />
                      {isResolving && (
                        <Loader2 className='w-4 h-4 animate-spin text-primary absolute right-3 top-2.5' />
                      )}
                    </div>
                    {fieldState.invalid && (
                      <FieldError errors={[fieldState.error]} />
                    )}
                  </Field>
                )}
              />
            </div>

            <Controller
              control={control}
              name='accountName'
              render={({ field, fieldState }) => (
                <Field>
                  <FieldLabel htmlFor='nok-account-name'>
                    Account name
                  </FieldLabel>
                  <Input
                    id='nok-account-name'
                    name={field.name}
                    value={field.value ?? ''}
                    readOnly
                    aria-readonly='true'
                    tabIndex={-1}
                    placeholder={
                      isResolving ? 'Looking up account name…' : 'Filled in from the bank'
                    }
                    className='rounded-sm uppercase bg-muted/40 cursor-default'
                  />
                  {field.value && !isResolving && !showNameWarning ? (
                    <span className='text-xs text-success flex items-center gap-1 font-medium'>
                      <ShieldCheck className='w-3.5 h-3.5' /> Account name from the bank
                    </span>
                  ) : !showNameWarning ? (
                    <FieldDescription>
                      We look up the name on the account from the bank. It cannot be typed.
                    </FieldDescription>
                  ) : null}
                  {showNameWarning && (
                    <div
                      role='status'
                      className='text-xs text-foreground bg-warning-container border border-warning/50 rounded-md p-2.5 flex items-start gap-2'
                    >
                      <AlertTriangle className='w-4 h-4 shrink-0 mt-0.5' />
                      <span>{NEXT_OF_KIN_NAME_WARNING}</span>
                    </div>
                  )}
                  {lookupError ? (
                    <p role='alert' className='text-sm text-destructive'>
                      {lookupError}
                    </p>
                  ) : (
                    fieldState.invalid && <FieldError errors={[fieldState.error]} />
                  )}
                </Field>
              )}
            />
          </div>

          <div className='flex gap-2 justify-end mt-4'>
            <Button
              type='button'
              variant='ghost'
              onClick={() => setOpen(false)}
              className='cursor-pointer rounded-sm h-10'
            >
              Cancel
            </Button>
            <Button
              type='submit'
              disabled={isSubmitting}
              className='cursor-pointer rounded-sm text-on-primary h-10'
            >
              {isSubmitting ? 'Submitting...' : 'Submit for Approval'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
