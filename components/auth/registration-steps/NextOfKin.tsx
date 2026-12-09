'use client'

import { useEffect, useRef, useState } from 'react'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { RegistrationFormValues } from '@/types/register.interface'
import { Control, Controller, useWatch, UseFormSetValue } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'
import { RootState } from '@/store'
import { AlertTriangle, Loader2, ShieldCheck } from 'lucide-react'
import banksList from '@/data/bank-list.json'
import { BankSelectCombobox } from '@/components/banking/BankSelectCombobox'
import type { Bank } from '@/lib/banking/provider'
import { resolveRegistrationAccountNameAction } from '@/models/auth/registration-bank'
import {
  NEXT_OF_KIN_NAME_WARNING,
  nextOfKinNameSharesToken,
} from '@/lib/domain/next-of-kin'
import { relationshipData } from './data'

const BANKS: Bank[] = (banksList as Bank[])
  .filter((bank) => bank.active !== false)
  .sort((a, b) => a.name.localeCompare(b.name))

const lookupKey = (bankCode?: string, accountNumber?: string) =>
  `${bankCode ?? ''}:${accountNumber ?? ''}`

/**
 * Registration step 3 (UF-13). The next of kin's bank comes from the bank list and the account
 * name is looked up with the bank through the public, rate-limited registration path; it cannot
 * be typed. `register` resolves the account again. No name-match rule applies (the account
 * belongs to the next of kin); we only warn when the names share nothing (OQ-41).
 */
const NextOfKin = ({
  control,
  setValue,
}: {
  control: Control<RegistrationFormValues>
  setValue: UseFormSetValue<RegistrationFormValues>
}) => {
  const { t } = useTranslation('auth')
  const email = useSelector((store: RootState) => store.register.step1.data.email)
  const [isResolving, setIsResolving] = useState(false)
  const [lookupError, setLookupError] = useState<string | null>(null)

  const kinName = useWatch({ control, name: 'name' }) as string | undefined
  const bankCode = useWatch({ control, name: 'bankCode' }) as string | undefined
  const bankName = useWatch({ control, name: 'bankName' }) as string | undefined
  const accountNumber = useWatch({ control, name: 'accountNumber' }) as string | undefined
  const accountName = useWatch({ control, name: 'accountName' }) as string | undefined

  // A name saved with this bank and number (e.g. coming Back to this step) needs no new lookup.
  const lastLookup = useRef<string | null>(
    accountName ? lookupKey(bankCode, accountNumber) : null,
  )
  const requestId = useRef(0)

  const key = lookupKey(bankCode, accountNumber?.trim())
  const ready = Boolean(bankCode) && /^\d{10}$/.test(accountNumber?.trim() ?? '')

  useEffect(() => {
    if (!ready || lastLookup.current === key) return
    lastLookup.current = key
    const id = ++requestId.current

    const lookup = async () => {
      setIsResolving(true)
      setLookupError(null)
      // No member name: the next of kin's account is not checked against the member (UF-09 note).
      const res = await resolveRegistrationAccountNameAction({
        bankCode: bankCode ?? '',
        accountNumber: accountNumber?.trim() ?? '',
        email: email ?? '',
      })
      if (id !== requestId.current) return
      setIsResolving(false)
      if (res.success) {
        setValue('accountName', res.accountName, { shouldValidate: true })
      } else {
        setValue('accountName', '')
        setLookupError(res.error ?? t('register.form.next_of_kin.account_name_hint'))
        // Allow another try with the same details (e.g. after waiting out a rate limit).
        lastLookup.current = null
      }
    }

    void lookup()
  }, [ready, key, bankCode, accountNumber, email, setValue, t])

  const showNameWarning =
    Boolean(accountName) && !isResolving && !nextOfKinNameSharesToken(kinName, accountName)

  return (
    <FieldGroup>
      <FieldGroup className='flex flex-col gap-1 md:flex-row'>
        <Controller
          name='name'
          control={control}
          render={({ field, fieldState }) => {
            return (
              <Field>
                <FieldLabel>
                  {t('register.form.next_of_kin.full_name')}
                </FieldLabel>
                <Input
                  {...field}
                  className='rounded-sm'
                  placeholder={t('register.form.next_of_kin.full_name')}
                />
                {fieldState.invalid && (
                  <FieldError errors={[fieldState.error]} />
                )}
              </Field>
            )
          }}
        />
        <Controller
          name='relationship'
          control={control}
          render={({ field, fieldState }) => {
            return (
              <Field>
                <FieldLabel>
                  {t('register.form.next_of_kin.relationship')}
                </FieldLabel>
                <Select
                  name={field.name}
                  value={(field.value as string | undefined) ?? ''}
                  // Radix can report '' while the form re-renders; never let that clear a choice.
                  onValueChange={(value) => {
                    if (value) field.onChange(value)
                  }}
                >
                  <SelectTrigger
                    className='rounded-sm'
                    aria-label={t('register.form.next_of_kin.relationship')}
                  >
                    <SelectValue
                      placeholder={t('register.form.next_of_kin.relationship')}
                    />
                  </SelectTrigger>
                  <SelectContent position='popper' className='rounded-md'>
                    {relationshipData.map((relationship) => {
                      return (
                        <SelectItem
                          value={relationship.value}
                          key={relationship.id}
                        >
                          {t(relationship.label)}
                        </SelectItem>
                      )
                    })}
                  </SelectContent>
                </Select>
                {fieldState.invalid && (
                  <FieldError errors={[fieldState.error]} />
                )}
              </Field>
            )
          }}
        />
      </FieldGroup>

      <FieldGroup className='flex flex-col gap-1 md:flex-row'>
        <Controller
          name='phoneNumber'
          control={control}
          render={({ field, fieldState }) => {
            return (
              <Field>
                <FieldLabel>
                  {t('register.form.next_of_kin.phone_number')}
                </FieldLabel>
                <Input
                  {...field}
                  className='rounded-sm'
                  placeholder={t('register.form.next_of_kin.phone_number')}
                />
                {fieldState.invalid && (
                  <FieldError errors={[fieldState.error]} />
                )}
              </Field>
            )
          }}
        />
        <Controller
          name='occupation'
          control={control}
          render={({ field, fieldState }) => {
            return (
              <Field>
                <FieldLabel>
                  {t('register.form.next_of_kin.occupation')}
                </FieldLabel>
                <Input
                  {...field}
                  className='rounded-sm'
                  placeholder={t('register.form.next_of_kin.occupation')}
                />
                {fieldState.invalid && (
                  <FieldError errors={[fieldState.error]} />
                )}
              </Field>
            )
          }}
        />
      </FieldGroup>

      <FieldGroup className='flex flex-col gap-1 md:flex-row'>
        <Controller
          name='address'
          control={control}
          render={({ field, fieldState }) => {
            return (
              <Field>
                <FieldLabel>
                  {t('register.form.next_of_kin.address')}
                </FieldLabel>
                <Textarea
                  {...field}
                  className='rounded-sm'
                  placeholder={t('register.form.next_of_kin.address')}
                />
                {fieldState.invalid && (
                  <FieldError errors={[fieldState.error]} />
                )}
              </Field>
            )
          }}
        />
      </FieldGroup>

      <Separator className='bg-outline-variant' />

      <h3>{t('register.form.next_of_kin.bank_details')}</h3>
      <FieldGroup className='flex flex-col gap-1 md:flex-row'>
        <Controller
          name='bankCode'
          control={control}
          render={({ fieldState }) => (
            <Field>
              <FieldLabel htmlFor='nok-registration-bank'>
                {t('register.form.next_of_kin.bank_name')}
              </FieldLabel>
              <BankSelectCombobox
                id='nok-registration-bank'
                banks={BANKS}
                selectedBankCode={bankCode}
                selectedBankName={bankName}
                placeholder={t('register.form.next_of_kin.bank_name')}
                className='h-9 text-sm bg-input'
                onSelectBank={(bank) => {
                  setValue('bankCode', bank.code, { shouldValidate: true })
                  setValue('bankName', bank.name, { shouldValidate: true })
                  setValue('accountName', '')
                  setLookupError(null)
                }}
              />
              {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
            </Field>
          )}
        />

        <Controller
          name='accountNumber'
          control={control}
          render={({ field, fieldState }) => (
            <Field>
              <FieldLabel htmlFor='nok-registration-account-number'>
                {t('register.form.next_of_kin.account_number')}
              </FieldLabel>
              <div className='relative'>
                <Input
                  {...field}
                  id='nok-registration-account-number'
                  value={(field.value as string | undefined) ?? ''}
                  inputMode='numeric'
                  autoComplete='off'
                  maxLength={10}
                  className='rounded-sm font-mono tracking-wider pr-9'
                  placeholder={t('register.form.next_of_kin.account_number')}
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
              {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
            </Field>
          )}
        />
      </FieldGroup>

      <Controller
        name='accountName'
        control={control}
        render={({ field, fieldState }) => (
          <Field>
            <FieldLabel htmlFor='nok-registration-account-name'>
              {t('register.form.next_of_kin.account_name')}
            </FieldLabel>
            <Input
              id='nok-registration-account-name'
              name={field.name}
              value={(field.value as string | undefined) ?? ''}
              readOnly
              aria-readonly='true'
              tabIndex={-1}
              className='rounded-sm uppercase bg-muted/40 cursor-default'
              placeholder={
                isResolving
                  ? t('register.form.next_of_kin.account_name_resolving')
                  : t('register.form.next_of_kin.account_name_placeholder')
              }
            />
            {field.value && !isResolving && !showNameWarning ? (
              <span className='text-xs text-success flex items-center gap-1 font-medium'>
                <ShieldCheck className='w-3.5 h-3.5' />{' '}
                {t('register.form.next_of_kin.account_name_verified')}
              </span>
            ) : !showNameWarning ? (
              <FieldDescription>
                {t('register.form.next_of_kin.account_name_hint')}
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
    </FieldGroup>
  )
}

export default NextOfKin
