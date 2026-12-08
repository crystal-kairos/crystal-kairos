import { describe, expect, it } from 'vitest'
import { toFormValues, toStoreData } from '@/components/auth/registration-steps/step-values'
import { registerInitialState } from '@/store/register.store'

describe('registration step values (UF-02)', () => {
  it('starts with no date of birth and no gender', () => {
    expect(registerInitialState.step1.data.dateOfBirth).toBe('')
    expect(registerInitialState.step1.data.gender).toBe('')
    expect(
      (toFormValues(1, registerInitialState.step1.data) as { dateOfBirth?: Date }).dateOfBirth,
    ).toBeUndefined()
  })

  it('stores a picked date as the calendar day and restores it', () => {
    const saved = toStoreData(
      { ...registerInitialState.step1.data, dateOfBirth: new Date(1985, 0, 31), gender: 'MALE' },
      registerInitialState.step1.data,
    )
    expect(saved.dateOfBirth).toBe('1985-01-31')
    expect(saved.gender).toBe('MALE')
    const restored = toFormValues(1, saved) as { dateOfBirth: Date }
    expect(restored.dateOfBirth.getFullYear()).toBe(1985)
    expect(restored.dateOfBirth.getMonth()).toBe(0)
    expect(restored.dateOfBirth.getDate()).toBe(31)
  })

  it('keeps only the step’s own keys and fills missing values with empty defaults', () => {
    const saved = toStoreData(
      { bankCode: '058', accountNumber: undefined, name: 'not a bank field' },
      registerInitialState.step2.data,
    )
    expect(saved).toEqual({ bankCode: '058', bankName: '', accountNumber: '', accountName: '' })
  })
})
