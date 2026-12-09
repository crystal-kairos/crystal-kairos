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
import banksList from '@/data/bank-list.json'
import { RegistrationFormValues } from '@/types/register.interface'
import { Control, Controller, useWatch, UseFormSetValue } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'
import { RootState } from '@/store'
import { AlertTriangle, Loader2, ShieldCheck } from 'lucide-react'
import { BankSelectCombobox } from '@/components/banking/BankSelectCombobox'
import type { Bank } from '@/lib/banking/provider'
import { resolveRegistrationAccountNameAction } from '@/models/auth/registration-bank'

interface BankingDetailsProps {
  control: Control<RegistrationFormValues>
  setValue: UseFormSetValue<RegistrationFormValues>
}

const BANKS: Bank[] = (banksList as Bank[])
  .filter((bank) => bank.active !== false)
  .sort((a, b) => a.name.localeCompare(b.name))

const lookupKey = (bankCode?: string, accountNumber?: string) =>
  `${bankCode ?? ''}:${accountNumber ?? ''}`

/**
 * Registration bank step (UF-02 / UF-09). The bank comes from the bank list (stored by code), and
 * the account name is looked up through the public, rate-limited registration path. The name cannot
 * be typed: `register` resolves the account and enforces `bankNamePolicy` again on the server.
 */
const BankingDetails = ({ control, setValue }: BankingDetailsProps) => {
  const { t } = useTranslation('auth')
  const email = useSelector((store: RootState) => store.register.step1.data.email)
  const memberName = useSelector((store: RootState) => store.register.step1.data.name)
  const [isResolving, setIsResolving] = useState(false)
  const [lookupError, setLookupError] = useState<string | null>(null)
  const [nameMismatchWarning, setNameMismatchWarning] = useState<string | null>(null)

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
      setNameMismatchWarning(null)
      const res = await resolveRegistrationAccountNameAction({
        bankCode: bankCode ?? '',
        accountNumber: accountNumber?.trim() ?? '',
        email: email ?? '',
        memberName: memberName?.trim() || undefined,
      })
      if (id !== requestId.current) return
      setIsResolving(false)
      if (res.success) {
        setValue('accountName', res.accountName, { shouldValidate: true })
        if ('nameMatch' in res && res.nameMatch && !res.nameMatch.isMatch) {
          setNameMismatchWarning(
            res.nameMatch.reason ||
              'This account name does not match the name you entered on Step 1. Use an account in your name, or skip this step and add one after approval.',
          )
        }
      } else {
        setValue('accountName', '')
        setLookupError(res.error ?? t('register.form.banking_details.account_name_hint'))
        // Allow another try with the same details (e.g. after waiting out a rate limit).
        lastLookup.current = null
      }
    }

    void lookup()
  }, [ready, key, bankCode, accountNumber, email, memberName, setValue, t])

  return (
    <FieldGroup>
      <FieldGroup className='flex flex-col gap-1 md:flex-row'>
        <Controller
          name='bankCode'
          control={control}
          render={({ fieldState }) => (
            <Field>
              <FieldLabel htmlFor='registration-bank'>
                {t('register.form.banking_details.bank_name')}
              </FieldLabel>
              <BankSelectCombobox
                id='registration-bank'
                banks={BANKS}
                selectedBankCode={bankCode}
                selectedBankName={bankName}
                placeholder={t('register.form.banking_details.bank_placeholder')}
                className='h-9 text-sm bg-input'
                onSelectBank={(bank) => {
                  setValue('bankCode', bank.code, { shouldValidate: true })
                  setValue('bankName', bank.name)
                  setValue('accountName', '')
                  setLookupError(null)
                  setNameMismatchWarning(null)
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
              <FieldLabel htmlFor='registration-account-number'>
                {t('register.form.banking_details.account_number')}
              </FieldLabel>
              <div className='relative'>
                <Input
                  {...field}
                  id='registration-account-number'
                  value={(field.value as string | undefined) ?? ''}
                  inputMode='numeric'
                  autoComplete='off'
                  maxLength={10}
                  className='rounded-sm font-mono tracking-wider pr-9'
                  placeholder={t('register.form.banking_details.account_number')}
                  onChange={(e) => {
                    const digits = e.target.value.replace(/\D/g, '').slice(0, 10)
                    field.onChange(digits)
                    if (digits !== accountNumber) {
                      setValue('accountName', '')
                      setLookupError(null)
                      setNameMismatchWarning(null)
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
            <FieldLabel htmlFor='registration-account-name'>
              {t('register.form.banking_details.account_name')}
            </FieldLabel>
            <Input
              id='registration-account-name'
              name={field.name}
              value={(field.value as string | undefined) ?? ''}
              readOnly
              aria-readonly='true'
              tabIndex={-1}
              className='rounded-sm uppercase bg-muted/40 cursor-default'
              placeholder={
                isResolving
                  ? t('register.form.banking_details.account_name_resolving')
                  : t('register.form.banking_details.account_name_placeholder')
              }
            />
            {field.value && !isResolving && !nameMismatchWarning ? (
              <span className='text-xs text-success flex items-center gap-1 font-medium'>
                <ShieldCheck className='w-3.5 h-3.5' />{' '}
                {t('register.form.banking_details.account_name_verified')}
              </span>
            ) : !nameMismatchWarning ? (
              <FieldDescription>
                {t('register.form.banking_details.account_name_hint')}
              </FieldDescription>
            ) : null}
            {nameMismatchWarning && (
              <div
                role='alert'
                className='text-xs text-error bg-error-container/20 border border-error/30 rounded-md p-2.5 flex items-start gap-2'
              >
                <AlertTriangle className='w-4 h-4 shrink-0 mt-0.5' />
                <span>
                  {nameMismatchWarning} You can use an account in your name, or skip this step and
                  add one after approval.
                </span>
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

export default BankingDetails
