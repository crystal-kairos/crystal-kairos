import {
  Assumptions,
  Gender,
  MembershipInterest,
  Relationship,
} from '@/generated/prisma/enums'
import * as z from 'zod'
import {
  checkDateOfBirth,
  DATE_OF_BIRTH_MESSAGES,
  localDateToYmd,
} from '@/lib/domain/date-of-birth'

/**
 * Date of birth picked in the browser (UF-02): required, the member must be 18 to 100 years old.
 * The server checks it again against the Lagos calendar in `register`.
 */
const dateOfBirthField = z
  .date({ error: 'Date of birth is required' })
  .superRefine((value, ctx) => {
    const result = checkDateOfBirth(localDateToYmd(value), localDateToYmd(new Date()))
    if (result !== 'OK') {
      ctx.addIssue({ code: 'custom', message: DATE_OF_BIRTH_MESSAGES[result] })
    }
  })

export const loginSchema = z.object({
  email: z.email('Invalid email address'),
  password: z.string().trim().min(1, 'Password is required'),
})

export const personalInfoSchema = z.object({
  name: z.string().trim().min(1, 'Full name is required'),
  email: z.email('Invalid email address'),
  address: z.string().trim().min(1, 'Address is required'),
  dateOfBirth: dateOfBirthField,
  gender: z.enum(Object.values(Gender), { error: 'Select your gender' }),
  phoneNumber: z.string().trim().min(1, 'Phone number is required'),
  occupation: z.string().trim().min(1, 'Occupation is required'),
  privacyConsent: z.boolean().optional(),
})

export const simplifiedRegistrationSchema = z.object({
  name: z.string().trim().min(1, 'Full name is required'),
  email: z.email('Invalid email address'),
  phoneNumber: z.string().trim().min(1, 'Phone number is required'),
  privacyConsent: z.boolean().refine((val) => val === true, {
    message: 'You must accept the privacy policy to register.',
  }),
  address: z.string().trim().optional(),
  dateOfBirth: z.date().optional(),
  gender: z.enum(Object.values(Gender)).optional(),
  occupation: z.string().trim().optional(),
  referralName: z.string().trim().optional(),
  referralPhoneNumber: z.string().trim().optional(),
})

export const bankInfoSchema = z.object({
  bankName: z.string().trim().min(1, 'Bank name is required'),
  accountNumber: z
    .string()
    .trim()
    .length(10, 'Account number must be 10 digits'),
  accountName: z.string().trim().min(1, 'Account name is required'),
})

/**
 * Registration bank step (UF-02): the bank is chosen from the bank list by code, and the account
 * name is filled in by the public resolve path. `register` resolves the account again on the
 * server and ignores the browser's account name.
 */
export const registrationBankSchema = z.object({
  bankCode: z.string().trim().min(1, 'Select your bank'),
  bankName: z.string().trim().min(1, 'Select your bank'),
  accountNumber: z
    .string()
    .trim()
    .regex(/^\d{10}$/, 'Account number must be 10 digits'),
  accountName: z
    .string()
    .trim()
    .min(1, 'Enter your bank and account number to look up the account name'),
})

export const nextOfKinSchema = z.object({
  name: z.string().trim().min(1, 'Name is required'),
  phoneNumber: z.string().trim().min(1, 'Phone number is required'),
  relationship: z.enum(Object.values(Relationship)),
  occupation: z.string().trim().min(1, 'Occupation is required'),
  address: z.string().trim().min(1, 'Address is required'),
  // UF-13: the bank comes from the bank list (code + name) and the account name is looked up
  // with the bank; the server resolves the account again and ignores the browser's name.
  bankCode: z.string().trim().min(1, 'Select the bank'),
  bankName: z.string().trim().min(1, 'Select the bank'),
  accountNumber: z
    .string()
    .trim()
    .regex(/^\d{10}$/, 'Account number must be 10 digits'),
  accountName: z
    .string()
    .trim()
    .min(1, 'Enter the bank and account number to look up the account name'),
})

export const membershipInfoSchema = z.object({
  interests: z
    .array(z.enum(Object.values(MembershipInterest) as [string, ...string[]]))
    .min(1, 'Select at least one interest'),
  referralName: z.string().trim().min(1, 'Referral name is required'),
  referralPhoneNumber: z
    .string()
    .trim()
    .min(1, 'Referral phone number is required'),
  assumptions: z
    .array(z.enum(Object.values(Assumptions) as [string, ...string[]]))
    .min(Object.values(Assumptions).length, 'All box must be checked'),
})

export const reviewAndSubmitSchema = z.object({
  termsAndConditions: z.boolean().refine((val) => val, {
    message: 'You must accept the terms and conditions',
  }),
})

export const setPasswordSchema = z
  .object({
    email: z.string().trim().min(1, 'Email is required'),
    password: z
      .string()
      .trim()
      .min(10, 'Password must be at least 10 characters long'),
    confirmPassword: z.string().trim().min(1, 'Confirm password is required'),
  })
  .refine((data) => data.password.toLowerCase() !== data.email.toLowerCase(), {
    message: 'Password must not match your email address',
    path: ['password'],
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: 'Passwords do not match',
    path: ['confirmPassword'],
  })

export type SetPasswordFormSchema = z.infer<typeof setPasswordSchema>
