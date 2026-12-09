'use client'

import { useState } from 'react'
import { z } from 'zod'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { createMemberAction } from '@/models/admin/actions'
import { toast } from 'sonner'
import { ArrowLeft, CheckCircle2, Loader2, UserPlus } from 'lucide-react'
import Link from 'next/link'
import { FieldError } from '@/components/ui/field'
import {
  MAX_LEGACY_MEMBERSHIP_NUMBER_LENGTH,
  validateLegacyMembershipNumber,
} from '@/lib/domain/membership-number'
import { MembershipNumber } from '@/components/members/MembershipNumber'

const formSchema = z
  .object({
    name: z.string().trim().min(2, 'Name must be at least 2 characters').max(120, 'Name must be at most 120 characters'),
    email: z.string().trim().email('Invalid email address'),
    confirmEmail: z.string().trim().email('Invalid email address'),
    legacyMembershipNumber: z
      .string()
      .optional()
      .refine(
        (val) => validateLegacyMembershipNumber(val).valid,
        {
          message: `Old membership number must be at most ${MAX_LEGACY_MEMBERSHIP_NUMBER_LENGTH} characters with no line breaks.`,
        },
      ),
  })
  .refine((data) => data.email.toLowerCase() === data.confirmEmail.toLowerCase(), {
    message: "Emails don't match",
    path: ['confirmEmail'],
  })

type NewMemberFormValues = z.infer<typeof formSchema>

interface CreatedMemberSummary {
  id: string
  name: string
  email: string
  membershipNumber: string
  legacyMembershipNumber: string | null
  emailSent: boolean
}

const NewMemberClient = () => {
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [createdMember, setCreatedMember] = useState<CreatedMemberSummary | null>(
    null,
  )

  const form = useForm<NewMemberFormValues>({
    mode: 'onChange',
    resolver: zodResolver(formSchema),
    defaultValues: {
      name: '',
      email: '',
      confirmEmail: '',
      legacyMembershipNumber: '',
    },
  })

  const onSubmit = async (values: NewMemberFormValues) => {
    setIsSubmitting(true)
    setFormError(null)
    try {
      const result = await createMemberAction({
        name: values.name,
        email: values.email,
        legacyMembershipNumber: values.legacyMembershipNumber,
      })

      if (result.success) {
        const summary: CreatedMemberSummary = {
          id: result.data.id,
          name: result.data.name,
          email: result.data.email,
          membershipNumber: result.data.membershipNumber,
          legacyMembershipNumber: result.data.legacyMembershipNumber,
          emailSent: result.data.emailSent,
        }
        setCreatedMember(summary)
        toast.success(
          summary.emailSent
            ? `Set-password email sent to ${summary.email}`
            : 'Member created. Set-password email could not be sent right now.',
        )
      } else {
        const fieldErrors = result.fieldErrors ?? {}
        let appliedFieldError = false
        for (const [field, messages] of Object.entries(fieldErrors)) {
          if (
            (field === 'name' ||
              field === 'email' ||
              field === 'legacyMembershipNumber') &&
            Array.isArray(messages) &&
            messages.length > 0
          ) {
            form.setError(field, { type: 'server', message: messages[0] })
            appliedFieldError = true
          }
        }
        const message = result.error || 'Failed to create member'
        if (!appliedFieldError) {
          setFormError(message)
        }
        toast.error(message)
      }
    } catch {
      const message = 'An unexpected error occurred.'
      setFormError(message)
      toast.error(message)
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleAddAnother = () => {
    setCreatedMember(null)
    setFormError(null)
    form.reset({
      name: '',
      email: '',
      confirmEmail: '',
      legacyMembershipNumber: '',
    })
  }

  return (
    <div className='p-4 md:p-6 lg:p-8 w-full max-w-2xl mx-auto'>
      <div className='mb-6'>
        <Link
          href='/admin/members'
          className='inline-flex items-center text-sm text-muted-foreground hover:text-primary transition-colors'
        >
          <ArrowLeft className='w-4 h-4 mr-2' />
          Back to members
        </Link>
      </div>

      {createdMember ? (
        <Card>
          <CardHeader>
            <div className='flex items-start gap-3'>
              <CheckCircle2 className='h-6 w-6 text-success shrink-0 mt-0.5' />
              <div className='space-y-1'>
                <CardTitle>Member added</CardTitle>
                <CardDescription>
                  {createdMember.emailSent
                    ? `Set-password email sent to ${createdMember.email}.`
                    : `Member created, but the set-password email could not be delivered to ${createdMember.email}.`}
                </CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent className='space-y-6'>
            <dl className='grid grid-cols-1 sm:grid-cols-2 gap-4 rounded-md border bg-muted/30 p-4 text-sm'>
              <div>
                <dt className='text-xs text-muted-foreground'>Full Name</dt>
                <dd className='font-medium mt-0.5'>{createdMember.name}</dd>
              </div>
              <div>
                <dt className='text-xs text-muted-foreground'>Email Address</dt>
                <dd className='font-medium mt-0.5 break-words'>
                  {createdMember.email}
                </dd>
              </div>
              <div className='sm:col-span-2'>
                <dt className='text-xs text-muted-foreground'>
                  Membership Number
                </dt>
                <dd className='mt-1'>
                  <MembershipNumber
                    number={createdMember.membershipNumber}
                    legacyNumber={createdMember.legacyMembershipNumber}
                    showLegacy
                    copyable
                  />
                </dd>
              </div>
            </dl>

            <div className='flex flex-col sm:flex-row gap-2'>
              <Button
                type='button'
                onClick={handleAddAnother}
                className='flex-1'
              >
                <UserPlus className='mr-2 h-4 w-4' />
                Add another
              </Button>
              <Button variant='outline' asChild className='flex-1'>
                <Link href={`/admin/members/${createdMember.id}`}>
                  View member
                </Link>
              </Button>
              <Button variant='ghost' asChild>
                <Link href='/admin/members'>Back to members</Link>
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>Add new member</CardTitle>
            <CardDescription>
              Register a new cooperative member. They will receive a
              set-password email and complete their profile on first sign-in.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {formError && (
              <div
                role='alert'
                className='mb-4 rounded-md border border-error/40 bg-error/10 px-3 py-2 text-sm text-error'
              >
                {formError}
              </div>
            )}

            <Form {...form}>
              <form
                onSubmit={form.handleSubmit(onSubmit)}
                className='space-y-5'
              >
                <FormField
                  control={form.control}
                  name='name'
                  render={({ field, fieldState }) => (
                    <FormItem>
                      <FormLabel>Full Name</FormLabel>
                      <FormControl>
                        <Input
                          placeholder='Enter member full name'
                          autoComplete='off'
                          className='text-base md:text-sm'
                          {...field}
                        />
                      </FormControl>
                      {fieldState.invalid && (
                        <FieldError errors={[fieldState.error]} />
                      )}
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name='email'
                  render={({ field, fieldState }) => (
                    <FormItem>
                      <FormLabel>Email Address</FormLabel>
                      <FormControl>
                        <Input
                          placeholder='Enter member email'
                          type='email'
                          autoComplete='off'
                          className='text-base md:text-sm'
                          {...field}
                        />
                      </FormControl>
                      {fieldState.invalid && (
                        <FieldError errors={[fieldState.error]} />
                      )}
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name='confirmEmail'
                  render={({ field, fieldState }) => (
                    <FormItem>
                      <FormLabel>Confirm Email Address</FormLabel>
                      <FormControl>
                        <Input
                          placeholder='Confirm member email'
                          type='email'
                          autoComplete='off'
                          className='text-base md:text-sm'
                          {...field}
                        />
                      </FormControl>
                      {fieldState.invalid && (
                        <FieldError errors={[fieldState.error]} />
                      )}
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name='legacyMembershipNumber'
                  render={({ field, fieldState }) => (
                    <FormItem>
                      <FormLabel>
                        Old Membership Number{' '}
                        <span className='font-normal text-muted-foreground'>
                          (optional)
                        </span>
                      </FormLabel>
                      <FormControl>
                        <Input
                          placeholder='e.g. OLD-0042'
                          autoComplete='off'
                          maxLength={MAX_LEGACY_MEMBERSHIP_NUMBER_LENGTH}
                          className='text-base md:text-sm font-mono'
                          {...field}
                          value={field.value ?? ''}
                        />
                      </FormControl>
                      <FormDescription>
                        Optional number from previous society records for
                        tracing. A new membership number is still assigned.
                      </FormDescription>
                      {fieldState.invalid && (
                        <FieldError errors={[fieldState.error]} />
                      )}
                    </FormItem>
                  )}
                />

                <Button
                  type='submit'
                  className='w-full'
                  disabled={isSubmitting}
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className='mr-2 h-4 w-4 animate-spin' />
                      Adding member...
                    </>
                  ) : (
                    'Add member'
                  )}
                </Button>
              </form>
            </Form>
          </CardContent>
        </Card>
      )}
    </div>
  )
}

export default NewMemberClient
