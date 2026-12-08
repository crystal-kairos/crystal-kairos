'use client'

import { Calendar } from '@/components/ui/calendar'
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { RegistrationFormValues } from '@/types/register.interface'
import { useMemo, useState } from 'react'
import { Control, Controller, UseFormSetValue } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { genderData } from './data'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { format } from 'date-fns'
import {
  dateOfBirthBounds,
  localDateToYmd,
  MIN_MEMBER_AGE_YEARS,
  ymdToLocalDate,
} from '@/lib/domain/date-of-birth'

function dateOfBirthToDate(value: unknown): Date | undefined {
  if (value == null || value === '') return undefined
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? undefined : value
  if (typeof value === 'string' || typeof value === 'number') {
    const d = new Date(value)
    return Number.isNaN(d.getTime()) ? undefined : d
  }
  return undefined
}

const PersonalInfo = ({
  control,
  onDateSelected,
}: {
  control: Control<RegistrationFormValues>
  onDateSelected: UseFormSetValue<RegistrationFormValues>
}) => {
  const { t } = useTranslation('auth')
  const [calendarIsOpen, setCalendarIsOpen] = useState(false)
  // UF-02: members are 18 to 100 years old; later and earlier days are disabled.
  const { earliestDob, latestDob } = useMemo(() => {
    const bounds = dateOfBirthBounds(localDateToYmd(new Date()))
    return {
      earliestDob: ymdToLocalDate(bounds.earliest) as Date,
      latestDob: ymdToLocalDate(bounds.latest) as Date,
    }
  }, [])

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
                  {t('register.form.personal_details.full_name')}
                </FieldLabel>
                <Input
                  {...field}
                  className='rounded-sm'
                  placeholder={t('register.form.personal_details.full_name')}
                />
                {fieldState.invalid && (
                  <FieldError errors={[fieldState.error]} />
                )}
              </Field>
            )
          }}
        />
        <Controller
          name='email'
          control={control}
          render={({ field, fieldState }) => {
            return (
              <Field>
                <FieldLabel>
                  {t('register.form.personal_details.email')}
                </FieldLabel>
                <Input
                  {...field}
                  className='rounded-sm'
                  placeholder={t('register.form.personal_details.email')}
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
          name='phoneNumber'
          control={control}
          render={({ field, fieldState }) => {
            return (
              <Field>
                <FieldLabel>
                  {t('register.form.personal_details.phone_number')}
                </FieldLabel>
                <Input
                  {...field}
                  className='rounded-sm'
                  placeholder={t('register.form.personal_details.phone_number')}
                />
                {fieldState.invalid && (
                  <FieldError errors={[fieldState.error]} />
                )}
              </Field>
            )
          }}
        />
        <Controller
          name='gender'
          control={control}
          render={({ field, fieldState }) => {
            return (
              <Field>
                <FieldLabel>
                  {t('register.form.personal_details.gender')}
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
                    aria-label={t('register.form.personal_details.gender')}
                  >
                    <SelectValue
                      placeholder={t(
                        'register.form.personal_details.gender_placeholder',
                      )}
                    />
                  </SelectTrigger>
                  <SelectContent position='popper' className='rounded-md'>
                    {genderData.map((gender) => {
                      return (
                        <SelectItem value={gender.value} key={gender.id}>
                          {t(gender.label)}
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
          name='address'
          control={control}
          render={({ field, fieldState }) => {
            return (
              <Field>
                <FieldLabel>
                  {t('register.form.personal_details.address')}
                </FieldLabel>
                <Textarea
                  {...field}
                  className='rounded-sm'
                  placeholder={t('register.form.personal_details.address')}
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
          name='dateOfBirth'
          control={control}
          render={({ field, fieldState }) => {
            const dob = dateOfBirthToDate(field.value)
            return (
              <Field>
                <FieldLabel>
                  {t('register.form.personal_details.date_of_birth')}
                </FieldLabel>
                <Popover open={calendarIsOpen} onOpenChange={setCalendarIsOpen}>
                  <PopoverTrigger asChild>
                    <Button
                      type='button'
                      variant='outline'
                      aria-label={t('register.form.personal_details.date_of_birth')}
                      className={cn(
                        'rounded-sm justify-start font-normal bg-input cursor-pointer',
                        !dob && 'text-muted-foreground',
                      )}
                    >
                      {dob
                        ? format(dob, 'dd/MM/yyyy')
                        : t('register.form.personal_details.date_of_birth_placeholder')}
                    </Button>
                  </PopoverTrigger>

                  <PopoverContent className='rounded-md w-auto p-0' align='start'>
                    <Calendar
                      mode='single'
                      selected={dob}
                      defaultMonth={dob ?? latestDob}
                      startMonth={earliestDob}
                      endMonth={latestDob}
                      disabled={[{ after: latestDob }, { before: earliestDob }]}
                      captionLayout='dropdown'
                      onSelect={(date) => {
                        if (!date) return
                        onDateSelected('dateOfBirth', date, {
                          shouldValidate: true,
                          shouldDirty: true,
                        })
                        setCalendarIsOpen(false)
                      }}
                    />
                  </PopoverContent>
                </Popover>
                <p className='text-xs text-muted-foreground'>
                  {t('register.form.personal_details.date_of_birth_hint', {
                    age: MIN_MEMBER_AGE_YEARS,
                  })}
                </p>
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
                  {t('register.form.personal_details.occupation')}
                </FieldLabel>
                <Input
                  {...field}
                  className='rounded-sm'
                  placeholder={t('register.form.personal_details.occupation')}
                />
                {fieldState.invalid && (
                  <FieldError errors={[fieldState.error]} />
                )}
              </Field>
            )
          }}
        />
      </FieldGroup>
    </FieldGroup>
  )
}

export default PersonalInfo
