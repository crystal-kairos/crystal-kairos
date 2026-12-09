import React from 'react'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Provider } from 'react-redux'
import { configureStore } from '@reduxjs/toolkit'
import { Gender, Relationship } from '@/generated/prisma/enums'

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@/models/auth', () => ({ register: vi.fn() }))
const mockResolve = vi.fn()
vi.mock('@/models/auth/registration-bank', () => ({
  resolveRegistrationAccountNameAction: (...args: unknown[]) => mockResolve(...args),
}))

import registerReducer, { registerInitialState } from '@/store/register.store'
import type { InitialState } from '@/types/register.interface'
import RegistrationForm from '@/components/auth/RegistrationForm'

// jsdom lacks these browser APIs that Radix and the calendar use.
if (!('ResizeObserver' in globalThis)) {
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
}
Element.prototype.scrollIntoView ||= () => {}
Element.prototype.hasPointerCapture ||= () => false

function renderWizard() {
  const preloaded: InitialState = {
    ...registerInitialState,
    step1: {
      data: {
        name: 'Ada Obi',
        email: 'ada@example.test',
        phoneNumber: '08012345678',
        dateOfBirth: '1990-05-17',
        gender: Gender.FEMALE,
        address: '1 Marina, Lagos',
        occupation: 'Trader',
      },
      hasErrors: false,
    },
    step2: {
      data: {
        bankCode: '058',
        bankName: 'Guaranty Trust Bank',
        accountNumber: '5012345678',
        accountName: 'ADA OBI',
      },
      hasErrors: false,
    },
    step3: {
      data: {
        ...registerInitialState.step3.data,
        relationship: Relationship.SPOUSE,
      },
      hasErrors: true,
    },
  }
  const store = configureStore({
    reducer: { register: registerReducer },
    preloadedState: { register: preloaded },
  })
  render(
    <Provider store={store}>
      <RegistrationForm />
    </Provider>,
  )
  return store
}

const continueButton = () =>
  screen.getByRole('button', { name: /register\.form\.buttons\.continue/ })
const backButton = () => screen.getByRole('button', { name: /register\.form\.buttons\.back/ })

describe('registration wizard keeps values when going Back (UF-02)', () => {
  it('keeps gender, date of birth, bank and relationship across Next and Back', async () => {
    const store = renderWizard()

    // Step 1 shows the saved choices.
    expect(screen.getByRole('combobox', { name: /personal_details\.gender/ })).toHaveTextContent(
      'register.form.personal_details.gender_female',
    )
    expect(
      screen.getByRole('button', { name: /personal_details\.date_of_birth/ }),
    ).toHaveTextContent('17/05/1990')

    fireEvent.click(continueButton())
    await screen.findByLabelText('register.form.banking_details.account_number')
    expect(screen.getByText('Guaranty Trust Bank')).toBeInTheDocument()

    // Partly retype the account number, then go Back: what was typed is kept.
    fireEvent.change(screen.getByLabelText('register.form.banking_details.account_number'), {
      target: { value: '50123' },
    })
    fireEvent.click(backButton())

    await screen.findByRole('combobox', { name: /personal_details\.gender/ })
    expect(screen.getByRole('combobox', { name: /personal_details\.gender/ })).toHaveTextContent(
      'register.form.personal_details.gender_female',
    )
    expect(
      screen.getByRole('button', { name: /personal_details\.date_of_birth/ }),
    ).toHaveTextContent('17/05/1990')
    expect(store.getState().register.step2.data.accountNumber).toBe('50123')
    expect(store.getState().register.step1.data.gender).toBe(Gender.FEMALE)

    // Forward again: the bank and the partial number are still there.
    fireEvent.click(continueButton())
    const accountInput = await screen.findByLabelText(
      'register.form.banking_details.account_number',
    )
    expect(accountInput).toHaveValue('50123')
    expect(screen.getByText('Guaranty Trust Bank')).toBeInTheDocument()
    expect(mockResolve).not.toHaveBeenCalled()

    // Complete the number: the name is looked up through the public path.
    mockResolve.mockResolvedValueOnce({ success: true, accountName: 'ADA OBI' })
    fireEvent.change(accountInput, { target: { value: '5012345678' } })
    await waitFor(() =>
      expect(screen.getByLabelText('register.form.banking_details.account_name')).toHaveValue(
        'ADA OBI',
      ),
    )
    expect(mockResolve).toHaveBeenCalledWith({
      bankCode: '058',
      accountNumber: '5012345678',
      email: 'ada@example.test',
      memberName: 'Ada Obi',
    })

    // Step 3 keeps its relationship after Back from step 3 and Continue again.
    fireEvent.click(continueButton())
    const relationship = await screen.findByRole('combobox', {
      name: /next_of_kin\.relationship/,
    })
    expect(relationship).toHaveTextContent('register.form.next_of_kin.relationships.spouse')
    fireEvent.click(backButton())
    await screen.findByLabelText('register.form.banking_details.account_number')
    fireEvent.click(continueButton())
    expect(
      await screen.findByRole('combobox', { name: /next_of_kin\.relationship/ }),
    ).toHaveTextContent('register.form.next_of_kin.relationships.spouse')
    expect(store.getState().register.step2.data).toMatchObject({
      bankCode: '058',
      accountNumber: '5012345678',
      accountName: 'ADA OBI',
    })
  })
})
