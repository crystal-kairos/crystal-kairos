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
import { Gender } from '@/generated/prisma/enums'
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

      const hasNextOfKinDetails = Boolean(
        nextOfKin?.name &&
        nextOfKin?.phoneNumber &&
        nextOfKin?.relationship,
      )

      if (hasNextOfKinDetails && nextOfKin) {
        await tx.nextOfKin.create({
          data: {
            userId: newUser.id,
            name: nextOfKin.name!.trim(),
            phoneNumber: nextOfKin.phoneNumber!.trim(),
            relationship: nextOfKin.relationship!,
            occupation: nextOfKin.occupation?.trim() || 'Not Specified',
            address: nextOfKin.address?.trim() || 'Not Specified',
            bankName: nextOfKin.bankName?.trim() || 'Not Specified',
            accountNumber: nextOfKin.accountNumber?.trim() || 'Not Specified',
            accountName: nextOfKin.accountName?.trim() || 'Not Specified',
          },
        })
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
