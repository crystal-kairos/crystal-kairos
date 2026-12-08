'use client'

import { useTranslation } from 'react-i18next'
import { Button } from '../ui/button'
import { registerStepsHeaderData } from './data'
import { Separator } from '../ui/separator'
import { cn } from '@/lib/utils'
import { useSelector } from 'react-redux'
import { RootState } from '@/store'
import { Check } from 'lucide-react'

const RegisterStepsHeader = () => {
  const { t } = useTranslation('auth')
  const { currentStep, stepsState } = useSelector(
    (store: RootState) => store.register,
  )

  const current =
    registerStepsHeaderData.find((item) => item.step === currentStep) ??
    registerStepsHeaderData[0]

  return (
    <div className='flex flex-col gap-2 w-full'>
      <div className='grid grid-cols-5 center w-full'>
        {registerStepsHeaderData.map((item, index) => {
          const isLast = registerStepsHeaderData.length === index + 1
          const isFirst = index === 0
          const isActive = currentStep === item.step
          const isComplete = !stepsState[item.step].hasErrors

          return (
            <div key={item.id} className=''>
              <div className='flex items-center justify-center'>
                <Separator
                  className={cn(
                    'shrink',
                    isFirst ? 'bg-transparent' : 'bg-secondary',
                  )}
                />
                <Button
                  size='icon'
                  className={cn(
                    isActive
                      ? 'bg-secondary text-on-secondary hover:bg-secondary/80'
                      : isComplete
                        ? 'bg-success text-on-success'
                        : 'bg-on-surface/40 text-background hover:bg-on-surface/40',
                  )}
                >
                  {isComplete ? <Check /> : item.step}
                </Button>
                <Separator
                  className={cn(
                    'shrink',
                    isLast ? 'bg-transparent' : 'bg-secondary',
                  )}
                />
              </div>
              {/* UF-02: on phones the five labels wrapped to three lines; only the current one is shown below. */}
              <p
                className={cn(
                  'hidden sm:block text-center text-xs mt-1',
                  isActive ? 'text-primary' : 'text-on-surface/40',
                )}
              >
                {t(item.label)}
              </p>
            </div>
          )
        })}
      </div>
      <p className='sm:hidden text-center text-sm' aria-live='polite'>
        <span className='text-muted-foreground'>
          {t('register.step_counter', {
            current: current.step,
            total: registerStepsHeaderData.length,
          })}
          {' · '}
        </span>
        <span className='font-medium text-primary'>{t(current.label)}</span>
      </p>
    </div>
  )
}

export default RegisterStepsHeader
