import {
  membershipInfoSchema,
  nextOfKinSchema,
  personalInfoSchema,
  registrationBankSchema,
  reviewAndSubmitSchema,
} from '@/schema/auth.schema'
import { localDateToYmd, ymdToLocalDate } from '@/lib/domain/date-of-birth'
import type {
  InitialState,
  RegistrationFormValues,
  RegistrationStepSchema,
} from '@/types/register.interface'

/**
 * Conversions between the registration store (plain, serialisable data) and each step's form
 * values (UF-02). Every step has its own form instance; it starts from these values and is saved
 * back with `toStoreData` on Back, Next, Skip and "complete later".
 */

export type RegistrationStepNumber = 1 | 2 | 3 | 4 | 5

export const REGISTRATION_STEP_SCHEMAS: Record<RegistrationStepNumber, RegistrationStepSchema> = {
  1: personalInfoSchema,
  2: registrationBankSchema,
  3: nextOfKinSchema,
  4: membershipInfoSchema,
  5: reviewAndSubmitSchema,
}

type StepKey = `step${RegistrationStepNumber}`

export function stepKey(step: RegistrationStepNumber): StepKey {
  return `step${step}` as StepKey
}

export type StepData<S extends RegistrationStepNumber> = InitialState[`step${S}`]['data']

/** Store data → form default values. The date of birth becomes a `Date` (or stays empty). */
export function toFormValues(
  step: RegistrationStepNumber,
  data: Record<string, unknown>,
): Partial<RegistrationFormValues> {
  if (step === 1) {
    return {
      ...data,
      dateOfBirth: ymdToLocalDate(typeof data.dateOfBirth === 'string' ? data.dateOfBirth : ''),
    } as Partial<RegistrationFormValues>
  }
  return { ...data } as Partial<RegistrationFormValues>
}

/**
 * Form values → store data, keeping only the step's own keys. A `Date` is stored as the calendar
 * day the member picked (`YYYY-MM-DD`); a missing value keeps the store's empty default.
 */
export function toStoreData<T extends Record<string, unknown>>(
  values: Record<string, unknown>,
  previous: T,
): T {
  const next: Record<string, unknown> = { ...previous }
  for (const key of Object.keys(previous)) {
    if (!(key in values)) continue
    let value = values[key]
    if (value instanceof Date) {
      value = Number.isNaN(value.getTime()) ? '' : localDateToYmd(value)
    }
    if (value === undefined || value === null) {
      value = Array.isArray(previous[key]) ? [] : typeof previous[key] === 'boolean' ? false : ''
    }
    next[key] = value
  }
  return next as T
}
