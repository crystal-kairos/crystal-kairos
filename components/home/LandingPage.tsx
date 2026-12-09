'use client'

import Link from 'next/link'
import { useTranslation } from 'react-i18next'
import Image from 'next/image'
import {
  ArrowRight,
  Users,
  Wallet,
  BadgeCheck,
  ShieldCheck,
  TrendingUp,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useState, useEffect } from 'react'
import heroImage from '@/public/cooperative_hero.png'

const HOW_IT_WORKS = [
  {
    step: '01',
    icon: Users,
    title: 'Join an e-ajo group',
    body: 'Apply for a slot in an e-ajo group set up by the society. Pick the month you want your payout and name a guarantor.',
    accent: 'bg-[#EAF1FB]',
  },
  {
    step: '02',
    icon: Wallet,
    title: 'Pay your contributions',
    body: "Pay by bank transfer to the society's account and upload the receipt. Staff check every receipt before it is added to your account.",
    accent: 'bg-[#F1F3F5]',
  },
  {
    step: '03',
    icon: BadgeCheck,
    title: 'Receive your payout',
    body: 'When your month comes and your contributions are up to date, the society pays the payout into your approved bank account.',
    accent: 'bg-[#FFF8E6]',
  },
]

const FEATURES = [
  {
    icon: ShieldCheck,
    title: 'Checked by staff',
    body: 'Every receipt is checked by the society’s staff before it counts, and payouts go only to bank accounts the society has checked.',
  },
  {
    icon: BadgeCheck,
    title: 'Clear records',
    body: 'Every payment is recorded in the society’s accounts. Mistakes are corrected with a reversal, never by editing, and you can see your own payments and balances at any time.',
  },
  {
    icon: TrendingUp,
    title: 'Savings plans and loans',
    body: 'Choose from the society’s fixed, regular and flexible savings plans. Members can apply for loans with a guarantor, based on their savings.',
  },
]

interface LandingPageProps {
  /** Valid, MFA-completed dashboard path for the signed-in user, or null when signed out / MFA-pending. */
  dashboardHref?: string | null
}

export const LandingPage = ({ dashboardHref = null }: LandingPageProps) => {
  const { t } = useTranslation('common')
  const [isScrolled, setIsScrolled] = useState(false)

  useEffect(() => {
    const handleScroll = () => setIsScrolled(window.scrollY > 10)
    window.addEventListener('scroll', handleScroll)
    return () => window.removeEventListener('scroll', handleScroll)
  }, [])

  return (
    <div className='flex flex-col min-h-screen antialiased'>
      {/* ─── TOP NAV ───────────────────────────────────── */}
      <header
        className={`fixed top-0 left-0 w-full h-16 z-50 transition-all duration-300 flex items-center px-4 sm:px-6 md:px-10 justify-between gap-2
          ${isScrolled ? 'bg-white border-b border-outline-variant shadow-sm' : 'bg-transparent'}`}
      >
        <Link
          href='/'
          className='font-heading font-bold text-lg sm:text-xl text-primary tracking-tight whitespace-nowrap'
        >
          Crystal Kairos
        </Link>
        <div className='flex items-center gap-2 sm:gap-3 shrink-0'>
          {dashboardHref ? (
            <Button
              asChild
              className='bg-primary text-on-primary hover:bg-primary-container text-sm font-bold px-4 sm:px-5 py-2 h-9 rounded-lg shadow-sm active:scale-95 transition-all'
            >
              <Link href={dashboardHref}>{t('header.nav_items.go_to_dashboard')}</Link>
            </Button>
          ) : (
            <>
              <Link
                href='/login'
                className='text-sm font-semibold text-primary hover:bg-surface-container-low px-3 sm:px-4 py-2 rounded-lg transition-colors whitespace-nowrap'
              >
                Log in
              </Link>
              <Button
                asChild
                className='bg-primary text-on-primary hover:bg-primary-container text-sm font-bold px-4 sm:px-5 py-2 h-9 rounded-lg shadow-sm active:scale-95 transition-all whitespace-nowrap'
              >
                <Link href='/register'>Register</Link>
              </Button>
            </>
          )}
        </div>
      </header>

      {/* ─── HERO SECTION ──────────────────────────────── */}
      <section className='relative pt-28 pb-24 px-6 md:px-10 bg-white overflow-hidden'>
        {/* Subtle gradient backdrop */}
        <div className='absolute inset-0 bg-linear-to-br from-[#F5F7FA] to-white pointer-events-none' />
        {/* Decorative blob */}
        <div className='absolute -top-40 -right-40 w-[600px] h-[600px] rounded-full bg-[#EAF1FB] opacity-40 blur-3xl pointer-events-none' />

        <div className='relative max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-2 gap-10 items-center'>
          {/* Left — copy */}
          <div className='flex flex-col gap-6 z-10'>
            <h1 className='text-4xl md:text-5xl font-bold font-heading text-primary leading-tight tracking-tight'>
              Your cooperative <br className='hidden md:block' />
              <span className='text-secondary'>savings, online.</span>
            </h1>

            <p className='text-base text-muted-foreground max-w-lg leading-relaxed'>
              Crystal Kairos brings the traditional ajo/esusu online. Save,
              join an e-ajo group and apply for loans with your cooperative
              society, and follow every payment from your dashboard.
            </p>

            <div className='flex flex-col sm:flex-row gap-3 mt-2'>
              {dashboardHref ? (
                <Button
                  asChild
                  className='bg-primary text-on-primary hover:bg-primary-container text-sm font-bold px-8 py-4 h-12 rounded-lg shadow-md active:scale-[0.98] transition-all flex items-center gap-2 w-full sm:w-auto'
                >
                  <Link href={dashboardHref}>{t('header.nav_items.go_to_dashboard')}<ArrowRight className='w-4 h-4' />
                  </Link>
                </Button>
              ) : (
                <Button
                  asChild
                  className='bg-primary text-on-primary hover:bg-primary-container text-sm font-bold px-8 py-4 h-12 rounded-lg shadow-md active:scale-[0.98] transition-all flex items-center gap-2 w-full sm:w-auto'
                >
                  <Link href='/register'>
                    Become a member
                    <ArrowRight className='w-4 h-4' />
                  </Link>
                </Button>
              )}
              <Button
                asChild
                variant='outline'
                className='border border-outline text-primary hover:bg-surface-container-low text-sm font-bold px-8 py-4 h-12 rounded-lg flex items-center justify-center gap-2 active:scale-[0.98] transition-all'
              >
                <a href='#how-it-works'>
                  See how it works
                </a>
              </Button>
            </div>
          </div>

          {/* Right — hero image */}
          <div className='relative h-[350px] md:h-[460px] w-full rounded-2xl overflow-hidden shadow-xl z-10'>
            <Image
              src={heroImage}
              alt='Crystal Kairos Digital Cooperative Platform'
              fill
              className='object-cover'
              priority
            />
          </div>
        </div>
      </section>

      {/* ─── HOW IT WORKS ──────────────────────────────── */}
      <section id='how-it-works' className='py-24 px-6 md:px-10 bg-[#F5F7FA]'>
        <div className='max-w-6xl mx-auto flex flex-col items-center'>
          <p className='text-xs font-bold text-secondary uppercase tracking-widest mb-3'>
            How e-ajo works
          </p>
          <h2 className='text-3xl md:text-4xl font-bold font-heading text-primary text-center mb-4'>
            Three steps to your payout
          </h2>
          <p className='text-base text-muted-foreground text-center max-w-2xl mb-14'>
            Group savings the way your society already runs them, with every
            receipt and payout recorded.
          </p>

          <div className='grid grid-cols-1 md:grid-cols-3 gap-6 w-full'>
            {HOW_IT_WORKS.map(({ step, icon: Icon, title, body, accent }) => (
              <div
                key={step}
                className='bg-white rounded-2xl p-8 shadow-sm border border-outline-variant/20 flex flex-col items-start gap-4 relative overflow-hidden group hover:-translate-y-1 transition-transform duration-300'
              >
                {/* Accent blob */}
                <div
                  className={`absolute top-0 right-0 w-24 h-24 ${accent} rounded-bl-full -mr-4 -mt-4 opacity-60 transition-transform group-hover:scale-125 duration-300`}
                />
                {/* Step number */}
                <span className='text-[11px] font-bold text-muted-foreground font-mono z-10'>
                  {step}
                </span>
                <div className='w-14 h-14 rounded-xl bg-primary flex items-center justify-center text-on-primary z-10'>
                  <Icon className='w-7 h-7' />
                </div>
                <h3 className='text-base font-bold text-primary font-heading z-10'>
                  {title}
                </h3>
                <p className='text-sm text-muted-foreground leading-relaxed z-10'>
                  {body}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ─── FEATURES ──────────────────────────────────── */}
      <section className='py-24 px-6 md:px-10 bg-white'>
        <div className='max-w-6xl mx-auto'>
          <div className='grid grid-cols-1 lg:grid-cols-2 gap-12 items-center'>
            <div className='flex flex-col gap-5'>
              <p className='text-xs font-bold text-secondary uppercase tracking-widest'>
                Why Crystal Kairos
              </p>
              <h2 className='text-3xl md:text-4xl font-bold font-heading text-primary leading-tight'>
                Built around your <br />
                cooperative society.
              </h2>
              <p className='text-base text-muted-foreground max-w-md leading-relaxed'>
                Your savings, loans and e-ajo contributions in one place, with
                the society’s staff checking every payment.
              </p>
              {dashboardHref ? (
                <Button
                  asChild
                  className='mt-2 w-fit bg-primary text-on-primary hover:bg-primary-container text-sm font-bold px-6 py-2 h-10 rounded-lg shadow-sm flex items-center gap-2'
                >
                  <Link href={dashboardHref}>{t('header.nav_items.go_to_dashboard')}<ArrowRight className='w-4 h-4' />
                  </Link>
                </Button>
              ) : (
                <Button
                  asChild
                  className='mt-2 w-fit bg-primary text-on-primary hover:bg-primary-container text-sm font-bold px-6 py-2 h-10 rounded-lg shadow-sm flex items-center gap-2'
                >
                  <Link href='/register'>
                    Become a member
                    <ArrowRight className='w-4 h-4' />
                  </Link>
                </Button>
              )}
            </div>
            <div className='flex flex-col gap-4'>
              {FEATURES.map(({ icon: Icon, title, body }) => (
                <div
                  key={title}
                  className='flex items-start gap-4 p-5 rounded-xl bg-[#F5F7FA] border border-outline-variant/15 hover:border-primary/20 transition-colors'
                >
                  <div className='w-10 h-10 rounded-lg bg-primary flex items-center justify-center text-on-primary shrink-0'>
                    <Icon className='w-5 h-5' />
                  </div>
                  <div>
                    <h4 className='text-sm font-bold text-primary mb-1'>
                      {title}
                    </h4>
                    <p className='text-xs text-muted-foreground leading-relaxed'>
                      {body}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* ─── CTA BANNER ────────────────────────────────── */}
      <section className='py-24 px-6 md:px-10 bg-primary relative overflow-hidden'>
        {/* Decorative blobs */}
        <div className='absolute -top-20 -left-20 w-64 h-64 rounded-full bg-white opacity-5 pointer-events-none' />
        <div className='absolute -bottom-20 -right-20 w-80 h-80 rounded-full bg-white opacity-5 pointer-events-none' />

        <div className='max-w-4xl mx-auto flex flex-col items-center gap-6 text-center relative'>
          <h2 className='text-3xl md:text-4xl font-bold font-heading text-on-primary leading-tight'>
            Ready to join?
          </h2>
          <p className='text-base text-on-primary/70 max-w-lg leading-relaxed'>
            Apply for membership online. The society reviews every
            application before your account is opened.
          </p>
          <div className='flex flex-col sm:flex-row gap-3 mt-2'>
            {dashboardHref ? (
              <Button
                asChild
                className='bg-white text-primary hover:bg-surface-container-low text-sm font-bold px-8 py-4 h-12 rounded-lg shadow-md flex items-center gap-2 active:scale-[0.98] transition-all'
              >
                <Link href={dashboardHref}>{t('header.nav_items.go_to_dashboard')}<ArrowRight className='w-4 h-4' />
                </Link>
              </Button>
            ) : (
              <>
                <Button
                  asChild
                  className='bg-white text-primary hover:bg-surface-container-low text-sm font-bold px-8 py-4 h-12 rounded-lg shadow-md flex items-center gap-2 active:scale-[0.98] transition-all'
                >
                  <Link href='/register'>
                    Apply for membership
                    <ArrowRight className='w-4 h-4' />
                  </Link>
                </Button>
                <Button
                  asChild
                  variant='outline'
                  className='border border-on-primary/30 bg-transparent text-on-primary hover:bg-white/10 text-sm font-bold px-8 py-4 h-12 rounded-lg flex items-center gap-2 active:scale-[0.98] transition-all'
                >
                  <Link href='/login'>Log in</Link>
                </Button>
              </>
            )}
          </div>
        </div>
      </section>

      {/* ─── FOOTER ────────────────────────────────────── */}
      <footer className='bg-primary text-on-primary py-14 px-6 md:px-10'>
        <div className='max-w-6xl mx-auto grid grid-cols-1 md:grid-cols-4 gap-8'>
          <div className='col-span-1 md:col-span-2 flex flex-col gap-4'>
            <span className='font-heading font-bold text-xl text-on-primary tracking-tight'>
              Crystal Kairos
            </span>
            <p className='text-sm text-on-primary/70 max-w-sm leading-relaxed'>
              Online savings, loans and e-ajo for members of the Crystal Kairos
              cooperative society.
            </p>
          </div>
          <div className='flex flex-col gap-3'>
            <h4 className='text-sm font-bold text-on-primary'>What we offer</h4>
            <span className='text-sm text-on-primary/60'>
              E-ajo groups
            </span>
            <span className='text-sm text-on-primary/60'>
              Savings plans
            </span>
            <span className='text-sm text-on-primary/60'>
              Loans
            </span>
          </div>
        </div>
        <div className='max-w-6xl mx-auto mt-12 pt-6 border-t border-on-primary/20 flex flex-col md:flex-row justify-between items-center gap-4'>
          <p className='text-xs text-on-primary/50'>
            © {new Date().getFullYear()} Crystal Kairos. All rights reserved.
          </p>
        </div>
      </footer>

      {/* Float animation */}
      <style>{`
        @keyframes float {
          0%, 100% { transform: translateY(0px); }
          50% { transform: translateY(-8px); }
        }
      `}</style>
    </div>
  )
}

export default LandingPage
