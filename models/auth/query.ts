'use server'

import { onMemberRegistered } from '@/features/notification/triggers/member.triggers'
import { prisma } from '@/lib/prisma'
import { setPasswordSchema, SetPasswordFormSchema } from '@/schema/auth.schema'
import {
  Step1State,
  Step2State,
  Step3State,
  Step4State,
  Step5State,
} from '@/types/register.interface'
import { hash } from 'bcryptjs'
import {
  consumePasswordSetupTokenAndSetPassword,
  issuePasswordSetupToken,
  TokenError,
  verifyPasswordSetupToken,
} from '@/lib/authz/tokens'
import { AdminPermission, PasswordSetupTokenPurpose } from '@/generated/prisma/enums'
import { AuthzError, requireAnyPermission } from '@/lib/authz/guards'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import { normalizePhoneNumber } from '@/lib/domain/eligibility'
import { Gender, Relationship } from '@/generated/prisma/enums'
import type { Prisma } from '@/generated/prisma/client'
import { checkDateOfBirth, DATE_OF_BIRTH_MESSAGES } from '@/lib/domain/date-of-birth'
import { lagosToday, parseDateOnly, toLagosDateString } from '@/lib/domain/dates'
import { getRequestClientIp } from '@/lib/authz/client-ip'
import {
  resolveRegistrationAccount,
  type RegistrationAccount,
} from '@/lib/services/registration-bank.service'
import {
  matchesNamePolicy,
  normaliseBankNamePolicy,
} from '@/lib/domain/bank-name-policy'
import { getSocietySetting } from '@/lib/services/society-settings.service'
import { AppError } from '@/lib/errors/app-error'

/** A `YYYY-MM-DD` date, or the Lagos calendar day of an ISO timestamp (older clients); null if unreadable. */
function toDateOfBirthYmd(value: Date | string): string | null {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) return value.trim()
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? null : toLagosDateString(parsed)
}

type RegistrationNextOfKin =
  | { data: Omit<Prisma.NextOfKinUncheckedCreateInput, 'userId'> }
  | { error: { success: false; error: string; code: string } }

const NEXT_OF_KIN_STEP_HINT = 'You can also skip the next-of-kin step and add one after approval.'

/**
 * Checks and resolves the registration next of kin (UF-13). Returns `null` when the step was
 * skipped (no name, phone or relationship), the row to create, or an error result.
 */
async function resolveRegistrationNextOfKin(
  nextOfKin: Partial<Step3State['data']> | null | undefined,
  email: string,
): Promise<RegistrationNextOfKin | null> {
  const name = nextOfKin?.name?.trim()
  const phoneNumber = nextOfKin?.phoneNumber?.trim()
  const relationship = nextOfKin?.relationship
  // A skipped step still carries the store's default relationship, so only typed fields count.
  const typed = [
    name,
    phoneNumber,
    nextOfKin?.occupation,
    nextOfKin?.address,
    nextOfKin?.bankCode,
    nextOfKin?.accountNumber,
  ].some((value) => Boolean(value?.trim()))
  if (!nextOfKin || !typed) return null

  const fail = (error: string, code = 'VALIDATION_ERROR') => ({
    error: { success: false as const, error: `Next of kin: ${error} ${NEXT_OF_KIN_STEP_HINT}`, code },
  })

  const occupation = nextOfKin.occupation?.trim()
  const address = nextOfKin.address?.trim()
  if (!name || !phoneNumber || !relationship || !occupation || !address) {
    return fail('name, phone number, relationship, occupation and address are all required.')
  }
  if (!Object.values(Relationship).includes(relationship)) {
    return fail('please select a valid relationship.')
  }
  const bankCode = nextOfKin.bankCode?.trim()
  const accountNumber = nextOfKin.accountNumber?.trim()
  if (!bankCode || !accountNumber) {
    return fail('select the bank and enter the 10-digit account number.')
  }

  let account: RegistrationAccount
  try {
    account = await resolveRegistrationAccount({
      bankCode,
      accountNumber,
      email,
      clientIp: await getRequestClientIp(),
    })
  } catch (error) {
    const message =
      error instanceof AppError
        ? error.message
        : 'We could not verify the bank account. Please try again.'
    return fail(message, error instanceof AppError ? error.code : 'EXTERNAL_SERVICE_ERROR')
  }

  return {
    data: {
      name,
      phoneNumber,
      relationship,
      occupation,
      address,
      bankName: account.bankName,
      accountNumber: account.accountNumber,
      accountName: account.accountName,
    },
  }
}

export const register = async (
  personalInfo: Partial<Step1State['data']> & {
    name: string
    email: string
    phoneNumber: string
    address?: string
    dateOfBirth?: Date | string
    gender?: Gender | '' | null
    occupation?: string
    privacyConsent?: boolean
  },
  bankInfo?: Partial<Step2State['data']> | null,
  nextOfKin?: Partial<Step3State['data']> | null,
  membershipInfo?: Partial<Step4State['data']> | null,
  reviewAndSubmit?: Partial<Step5State['data']> | null,
) => {
  try {
    if (!personalInfo?.name || !personalInfo?.email || !personalInfo?.phoneNumber) {
      return {
        success: false,
        error: 'Full name, email address, and phone number are required for registration.',
      }
    }

    const email = personalInfo.email.trim().toLowerCase()
    const name = personalInfo.name.trim()

    // Normalise and check phone number uniqueness (A-22)
    const normalizedPhone = normalizePhoneNumber(personalInfo.phoneNumber)

    // Check if user already exists
    const existingUser = await prisma.user.findUnique({
      where: { email },
    })
    if (existingUser) {
      return {
        success: false,
        error: 'Unable to complete registration with the provided details.',
      }
    }

    const existingPhone = await prisma.userInfo.findFirst({
      where: { phoneNumber: normalizedPhone },
    })
    if (existingPhone) {
      return {
        success: false,
        error:
          'A member with this phone number is already registered. Please contact an administrator.',
      }
    }

    // Date of birth (UF-02): optional on quick registration, but when given the member must be
    // 18 to 100 years old on today's Lagos date.
    let dob: Date | null = null
    if (personalInfo.dateOfBirth) {
      const ymd = toDateOfBirthYmd(personalInfo.dateOfBirth)
      const check = ymd ? checkDateOfBirth(ymd, lagosToday()) : 'INVALID'
      if (!ymd || check !== 'OK') {
        return {
          success: false,
          error: DATE_OF_BIRTH_MESSAGES[check === 'OK' ? 'INVALID' : check],
          code: 'VALIDATION_ERROR',
        }
      }
      dob = parseDateOnly(ymd)
    }

    const gender = personalInfo.gender || null
    if (gender && !Object.values(Gender).includes(gender)) {
      return { success: false, error: 'Please select a valid gender.', code: 'VALIDATION_ERROR' }
    }

    // Optional bank account (UF-02 / UF-09): only a bank code from the bank list and a 10-digit
    // number are taken from the browser. The account is resolved again here and checked against
    // the society's live `bankNamePolicy`; the browser's account name is ignored.
    let bankAccount: RegistrationAccount | null = null
    const bankCode = bankInfo?.bankCode?.trim()
    const bankAccountNumber = bankInfo?.accountNumber?.trim()
    if (bankCode && bankAccountNumber) {
      try {
        bankAccount = await resolveRegistrationAccount({
          bankCode,
          accountNumber: bankAccountNumber,
          email,
          clientIp: await getRequestClientIp(),
        })
      } catch (error) {
        const message =
          error instanceof AppError
            ? error.message
            : 'We could not verify your bank account. Please try again.'
        return {
          success: false,
          error: `Bank details: ${message} You can also skip the bank step and add an account after approval.`,
          code: error instanceof AppError ? error.code : 'EXTERNAL_SERVICE_ERROR',
        }
      }

      // UF-09: enforce live bankNamePolicy against the registrant's name.
      const bankNamePolicy = normaliseBankNamePolicy(await getSocietySetting('bankNamePolicy'))
      const nameMatch = matchesNamePolicy(name, bankAccount.accountName, bankNamePolicy)
      if (!nameMatch.isMatch) {
        return {
          success: false,
          code: 'BANK_NAME_POLICY_MISMATCH',
          error: `Bank details: The account name returned by the bank (${bankAccount.accountName}) does not match your registered name under the society’s bank name policy. Use an account in your name, or skip the bank step and add an account after approval.`,
        }
      }

      const existingBank = await prisma.bankAccount.findFirst({
        where: {
          accountNumber: bankAccount.accountNumber,
          user: { isActive: true },
        },
      })
      if (existingBank) {
        return {
          success: false,
          error:
            'This bank account is already registered by another member. Please contact an administrator.',
        }
      }
    }

    // Next of kin (UF-13): optional as a whole, but when given every field is required and the
    // bank account is resolved here from the bank code and number; the browser's account name is
    // ignored. No name-match rule (the account is the next of kin's); a name that shares nothing
    // with the next of kin is accepted (warning only, OQ-41).
    const kin = await resolveRegistrationNextOfKin(nextOfKin, email)
    if (kin && 'error' in kin) return kin.error

    // Create a new user
    const { user } = await prisma.$transaction(async (tx) => {
      const newUser = await tx.user.create({
        data: {
          email,
          name,
        },
      })

      await tx.userInfo.create({
        data: {
          userId: newUser.id,
          address: personalInfo.address?.trim() || null,
          dateOfBirth: dob,
          gender,
          occupation: personalInfo.occupation?.trim() || null,
          phoneNumber: normalizedPhone,
        },
      })

      if (bankAccount) {
        await tx.bankAccount.create({
          data: {
            userId: newUser.id,
            bankCode: bankAccount.bankCode,
            bankName: bankAccount.bankName,
            accountNumber: bankAccount.accountNumber,
            accountName: bankAccount.accountName,
            isPrimary: true,
            isVerified: true,
            verifiedAt: new Date(),
          },
        })
      }

      if (kin) {
        await tx.nextOfKin.create({ data: { userId: newUser.id, ...kin.data } })
      }

      await tx.membership.create({
        data: {
          userId: newUser.id,
          interests: membershipInfo?.interests || [],
          referralName: membershipInfo?.referralName?.trim() || null,
          referralPhoneNumber: membershipInfo?.referralPhoneNumber?.trim() || null,
          assumptions: membershipInfo?.assumptions || [],
        },
      })

      // Record technical baseline privacy consent (D-21, §1.10)
      await tx.privacyConsent.create({
        data: {
          userId: newUser.id,
          noticeVersion: 'v1.0',
          acceptedAt: new Date(),
        },
      })

      return { user: newUser }
    })

    if (user) {
      try {
        await onMemberRegistered(user.id)
      } catch (error) {
        console.error('Registration notification failed:', error)
      }
    }

    return { success: true, message: 'Registration successful', user }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'register',
      fallbackMessage: 'Unable to complete registration. Please try again.',
    })
    return {
      success: false,
      error: err.error,
      code: err.code,
      fieldErrors: err.fieldErrors,
      correlationId: err.correlationId,
    }
  }
}

/**
 * Issues a single-use password setup token.
 * Requires an authenticated staff user with member approval/creation or staff management permissions.
 */
export const signUser = async (userId: string, userEmail: string) => {
  try {
    const actor = await requireAnyPermission([
      AdminPermission.MEMBERS_APPROVE,
      AdminPermission.MEMBERS_CREATE,
      AdminPermission.STAFF_MANAGE,
    ])

    const targetUser = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, hasSetPassword: true },
    })

    if (
      !targetUser ||
      targetUser.email.trim().toLowerCase() !== userEmail.trim().toLowerCase()
    ) {
      return {
        success: false,
        error: 'Unable to issue setup token for this account.',
      }
    }

    const issued = await issuePasswordSetupToken({
      userId: targetUser.id,
      purpose: PasswordSetupTokenPurpose.SET_PASSWORD,
      createdById: actor.id,
    })

    return { success: true, token: issued.rawToken }
  } catch (error) {
    if (error instanceof AuthzError) {
      return {
        success: false,
        code: error.code,
        error: 'Unauthorized to issue setup tokens.',
      }
    }
    const err = toActionErrorResult(error, {
      actionName: 'signUser',
      fallbackMessage: 'Unable to issue setup token.',
      context: { userId },
    })
    return {
      success: false,
      error: err.error,
      code: err.code,
      correlationId: err.correlationId,
    }
  }
}

export const verifyToken = async (token: string) => {
  try {
    const verified = await verifyPasswordSetupToken({
      rawToken: token,
      purpose: PasswordSetupTokenPurpose.SET_PASSWORD,
    })

    return {
      success: true,
      data: {
        userId: verified.userId,
        userEmail: verified.userEmail,
      },
    }
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof TokenError
          ? error.message
          : 'This setup link is no longer valid.',
    }
  }
}

export const verifyPasswordSetToken = async (token: string) => {
  try {
    const verified = await verifyPasswordSetupToken({
      rawToken: token,
      purpose: PasswordSetupTokenPurpose.SET_PASSWORD,
    })

    return {
      success: true,
      data: {
        userId: verified.userId,
        userEmail: verified.userEmail,
      },
    }
  } catch (error) {
    if (error instanceof TokenError && error.code === 'ACCOUNT_NOT_ELIGIBLE') {
      return {
        success: false,
        error: error.message,
        redirect: '/login',
      }
    }
    return {
      success: false,
      data: null,
      error:
        error instanceof TokenError
          ? error.message
          : 'This setup link is no longer valid.',
    }
  }
}

export const setPassword = async (
  formData: SetPasswordFormSchema,
  token: string,
) => {
  try {
    const parsed = setPasswordSchema.parse(formData)
    const hashedPassword = await hash(parsed.password, 12)

    const result = await consumePasswordSetupTokenAndSetPassword({
      rawToken: token,
      email: parsed.email,
      passwordHash: hashedPassword,
      purpose: PasswordSetupTokenPurpose.SET_PASSWORD,
    })

    return {
      success: true,
      data: {
        id: result.userId,
        email: result.email,
      },
    }
  } catch (error) {
    if (error instanceof TokenError) {
      return {
        success: false,
        data: null,
        code: error.code,
        error: error.message,
      }
    }
    const err = toActionErrorResult(error, {
      actionName: 'setPassword',
      fallbackMessage: 'This setup link is no longer valid.',
    })
    return {
      success: false,
      data: null,
      error: err.error,
      code: err.code,
      fieldErrors: err.fieldErrors,
      correlationId: err.correlationId,
    }
  }
}
