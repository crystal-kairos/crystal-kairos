'use client'

import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import Logo from '@/components/common/Logo'

const RegisterPageHead = () => {
  const { t } = useTranslation('auth')
  return (
    <div className='flex flex-col items-start w-full gap-4'>
      {/* UF-02: a way back to the home page above the form (the side panel is hidden on phones). */}
      <div className='flex w-full items-center justify-between gap-3'>
        {/* The side panel shows the logo from md up. */}
        <div className='md:hidden'>
          <Logo href='/' showText={false} />
        </div>
        <Link
          href='/'
          className='ml-auto inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground'
        >
          <ArrowLeft className='w-4 h-4' /> {t('register.back_home')}
        </Link>
      </div>
      <div>
        <h2 className='font-heading font-bold text-2xl md:text-3xl text-primary tracking-tight'>
          Membership Registration
        </h2>
        <p className='text-muted-foreground mt-1'>
          Join the Crystal Kairos community and grow your wealth today
        </p>
      </div>
    </div>
  )
}

export default RegisterPageHead
