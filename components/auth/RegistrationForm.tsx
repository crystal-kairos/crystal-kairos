'use client'

import { useDispatch, useSelector } from 'react-redux'
import { Button } from '../ui/button'
import { CardContent, CardFooter, CardHeader, CardTitle } from '../ui/card'
import { RootState } from '@/store'
import { useMemo, useState } from 'react'
import { registerStepsHeaderData } from './data'
import { useTranslation } from 'react-i18next'
import { MoveLeft, MoveRight } from 'lucide-react'
import { useForm } from 'react-hook-form'
import { standardSchemaResolver } from '@hookform/resolvers/standard-schema'
import { type RegistrationFormValues } from '@/types/register.interface'
import PersonalInfo from './registration-steps/PersonalInfo'
import {
  registerInitialState,
  resetRegistration,
  setCurrentStep,
  setStep1,
  setStep2,
  setStep3,
  setStep4,
  setStep5,
  setStepsState,
} from '@/store/register.store'
import BankingDetails from './registration-steps/BankingDetails'
import NextOfKin from './registration-steps/NextOfKin'
import Interests from './registration-steps/Interests'
import Review from './registration-steps/Review'
import { register } from '@/models/auth'
import { toast } from 'sonner'
import RegistrationFormWrapper from './RegistrationFormWrapper'
import { useRouter } from 'next/navigation'
import { REDIRECT_DELAY } from '@/lib/constants'
import {
  REGISTRATION_STEP_SCHEMAS,
  stepKey,
  toFormValues,
  toStoreData,
  type RegistrationStepNumber,
} from './registration-steps/step-values'

const STEP_SETTERS = {
  1: setStep1,
  2: setStep2,
  3: setStep3,
  4: setStep4,
  5: setStep5,
} as const

const LAST_STEP: RegistrationStepNumber = 5

/**
 * Registration wizard (UF-02). Each step gets its own form instance (keyed by step number), so a
 * step's selects and comboboxes mount with the values saved in the store and are never reset by
 * another step's values. The current step's values are saved to the store before every step
 * change (Back, Next, Skip) and before "complete later".
 */
const RegistrationForm = () => {
  const currentStep = useSelector(
    (store: RootState) => store.register.currentStep,
  ) as RegistrationStepNumber
  return <RegistrationStepForm key={currentStep} step={currentStep} />
}

const RegistrationStepForm = ({ step }: { step: RegistrationStepNumber }) => {
  const registerState = useSelector((store: RootState) => store.register)
  const { t } = useTranslation('auth')
  const dispatch = useDispatch()
  const router = useRouter()
  const [loading, setLoading] = useState(false)

  const stepInfo =
    registerStepsHeaderData.find((item) => item.step === step) ||
    registerStepsHeaderData[0]
  const schema = REGISTRATION_STEP_SCHEMAS[step]
  const storedData = registerState[stepKey(step)].data as Record<string, unknown>

  // Read once when the step mounts; later store updates come from this form itself.
  const [defaultValues] = useState(() => toFormValues(step, storedData))

  const {
    handleSubmit,
    control,
    setValue,
    getValues,
  } = useForm<RegistrationFormValues>({
    resolver: standardSchemaResolver(schema as never),
    mode: 'onSubmit',
    defaultValues,
  })

  /** Saves this step's current values; returns the saved data. */
  const saveStep = (
    values: Record<string, unknown>,
    hasErrors: boolean,
  ): Record<string, unknown> => {
    const data = toStoreData(values, storedData)
    const setter = STEP_SETTERS[step] as unknown as (payload: {
      data: Record<string, unknown>
      hasErrors: boolean
    }) => ReturnType<typeof setStep1>
    dispatch(setter({ data, hasErrors }))
    dispatch(
      setStepsState({ ...registerState.stepsState, [step]: { hasErrors } }),
    )
    return data
  }

  const goToStep = (target: number) => {
    dispatch(setCurrentStep(target))
  }

  /** Values of every step for `register`, with this step's live values. */
  const collectSteps = (current: Record<string, unknown> | null) => {
    const pick = (n: RegistrationStepNumber) =>
      n === step && current ? current : registerState[stepKey(n)].data
    return {
      step1: pick(1) as typeof registerState.step1.data,
      step2: pick(2) as typeof registerState.step2.data,
      step3: pick(3) as typeof registerState.step3.data,
      step4: pick(4) as typeof registerState.step4.data,
      step5: pick(5) as typeof registerState.step5.data,
    }
  }

  const submitRegistration = async (
    steps: ReturnType<typeof collectSteps>,
    includeFinalStep: boolean,
  ) => {
    setLoading(true)
    const response = await register(
      steps.step1,
      steps.step2,
      steps.step3,
      steps.step4,
      includeFinalStep ? steps.step5 : undefined,
    )
    setLoading(false)

    if (!response.success || response.error) {
      toast.error(response.error)
      return
    }

    toast.success('Registration successful')
    setTimeout(() => {
      router.replace('/register/success')
      dispatch(resetRegistration())
    }, REDIRECT_DELAY)
  }

  const handleBack = () => {
    // Keep what was typed, even if this step is not complete yet.
    saveStep(
      getValues() as Record<string, unknown>,
      registerState.stepsState[step]?.hasErrors ?? true,
    )
    goToStep(step - 1)
  }

  const handleSkipStep = () => {
    // A skipped step is not sent: clear it so earlier, half-typed values are not submitted.
    saveStep(
      registerInitialState[stepKey(step)].data as Record<string, unknown>,
      true,
    )
    if (step < LAST_STEP) goToStep(step + 1)
  }

  const onQuickRegister = async (formData: RegistrationFormValues) => {
    const saved = saveStep(formData as Record<string, unknown>, false)
    // Later steps are sent only if the member already filled them in (they are optional).
    await submitRegistration(collectSteps(saved), false)
  }

  const handleCompleteLater = async () => {
    // Send this step only when it is complete; otherwise it counts as skipped.
    const values = getValues() as Record<string, unknown>
    const complete = schema.safeParse(values).success
    const saved = saveStep(
      complete
        ? values
        : (registerInitialState[stepKey(step)].data as Record<string, unknown>),
      !complete,
    )
    await submitRegistration(collectSteps(saved), false)
  }

  const onSubmit = async (formData: RegistrationFormValues) => {
    const saved = saveStep(formData as Record<string, unknown>, false)
    if (step < LAST_STEP) {
      goToStep(step + 1)
      return
    }
    await submitRegistration(collectSteps(saved), true)
  }

  const content = useMemo(() => {
    switch (step) {
      case 1:
        return <PersonalInfo control={control} onDateSelected={setValue} />
      case 2:
        return <BankingDetails control={control} setValue={setValue} />
      case 3:
        return <NextOfKin control={control} setValue={setValue} />
      case 4:
        return <Interests control={control} />
      case 5:
        return <Review control={control} />
    }
  }, [step, control, setValue])

  return (
    <RegistrationFormWrapper currentStep={step}>
      <CardHeader>
        <CardTitle className='flex gap-2'>
          <stepInfo.icon />
          <h3 className='font-semibold'>{t(stepInfo.label)}</h3>
        </CardTitle>
      </CardHeader>
      <form onSubmit={handleSubmit(onSubmit)} className='flex flex-col gap-8'>
        <CardContent>{content}</CardContent>

        <CardFooter className='flex flex-col sm:flex-row justify-between gap-3'>
          <div className='flex items-center gap-2'>
            <Button
              type='button'
              variant='ghost'
              className='cursor-pointer disabled:opacity-0'
              disabled={step === 1 || loading}
              onClick={handleBack}
            >
              <MoveLeft className='w-4 h-4 mr-1' />{' '}
              {t('register.form.buttons.back')}
            </Button>
            {step > 1 && step < LAST_STEP && (
              <Button
                type='button'
                variant='ghost'
                className='text-muted-foreground hover:text-foreground text-xs cursor-pointer'
                onClick={handleSkipStep}
                disabled={loading}
              >
                {t('register.form.buttons.skip_step')}
              </Button>
            )}
          </div>

          <div className='flex flex-wrap items-center justify-end gap-2'>
            {step === 1 && (
              <Button
                type='button'
                variant='outline'
                className='cursor-pointer text-xs'
                onClick={handleSubmit(onQuickRegister)}
                disabled={loading}
              >
                {loading
                  ? t('register.form.buttons.loading')
                  : t('register.form.buttons.quick_register')}
              </Button>
            )}
            {step > 1 && step < LAST_STEP && (
              <Button
                type='button'
                variant='outline'
                className='cursor-pointer text-xs'
                onClick={handleCompleteLater}
                disabled={loading}
              >
                {loading
                  ? t('register.form.buttons.loading')
                  : t('register.form.buttons.complete_later')}
              </Button>
            )}
            <Button
              type='submit'
              className='rounded-sm text-on-primary cursor-pointer'
              disabled={loading}
            >
              {t(
                step === LAST_STEP
                  ? loading
                    ? 'register.form.buttons.loading'
                    : 'register.form.buttons.submit'
                  : 'register.form.buttons.continue',
              )}{' '}
              <MoveRight className='w-4 h-4 ml-1' />
            </Button>
          </div>
        </CardFooter>
      </form>
    </RegistrationFormWrapper>
  )
}

export default RegistrationForm
