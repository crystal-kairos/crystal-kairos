import Link from 'next/link'
import type { ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'
import { AlertTriangle, ArrowRight, HandCoins, Handshake, Inbox, PiggyBank, Users, Wallet } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { formatNaira } from '@/lib/domain/money'
import { cn } from '@/lib/utils'
import type { MemberOverviewAccess } from '@/lib/domain/member-overview'
import type { MemberOverviewData, OverviewActivityRow } from '@/lib/services/member-overview.service'

/**
 * UF-10: the member detail mini-dashboard (admin). A server component: it only renders the data
 * `getMemberOverviewForStaff` loaded for the cards this viewer may see.
 */

const naira = (n: number) => formatNaira(n)

/** "15 May 2026" for a date-only string or an ISO instant, in Lagos time. */
function formatDay(value: string | null | undefined): string {
  if (!value) return '—'
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00+01:00`) : new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Lagos' })
}

/** "WITHDRAWAL_PENDING" → "Withdrawal pending". */
function humanise(status: string | null | undefined): string {
  if (!status) return '—'
  const words = status.toLowerCase().split('_')
  return [words[0].charAt(0).toUpperCase() + words[0].slice(1), ...words.slice(1)].join(' ')
}

const WARN = new Set(['OVERDUE', 'DEFAULTED', 'FAILED', 'REJECTED', 'HELD', 'READY_FOR_EXECUTION', 'NOTICE_ISSUED'])
const GOOD = new Set(['ACTIVE', 'CONFIRMED', 'CONSENTED', 'PAID', 'ELIGIBLE', 'APPROVED', 'MATURED', 'COMPLETED'])

function StatusTag({ status }: { status: string | null | undefined }) {
  const tone = status && WARN.has(status) ? 'warn' : status && GOOD.has(status) ? 'good' : 'neutral'
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap',
        tone === 'warn' && 'bg-error-container/40 text-error',
        tone === 'good' && 'bg-success-container/40 text-success',
        tone === 'neutral' && 'bg-muted text-muted-foreground',
      )}
    >
      {humanise(status)}
    </span>
  )
}

function OverviewCard({
  title,
  Icon,
  viewAll,
  error,
  children,
  testId,
}: {
  title: string
  Icon: LucideIcon
  viewAll?: { href: string; label?: string } | null
  error?: string
  children: ReactNode
  testId: string
}) {
  return (
    <Card className='gap-3 rounded-md py-4' data-testid={testId}>
      <CardHeader className='flex flex-row items-center justify-between gap-2 px-4'>
        <CardTitle className='flex items-center gap-2 text-sm font-semibold text-primary'>
          <span className='flex items-center justify-center rounded-sm bg-primary/10 p-1.5 text-primary'>
            <Icon size={16} aria-hidden />
          </span>
          {title}
        </CardTitle>
        {viewAll ? (
          <Link
            href={viewAll.href}
            className='inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline'
          >
            {viewAll.label ?? 'View all'}
            <ArrowRight size={12} aria-hidden />
          </Link>
        ) : null}
      </CardHeader>
      <CardContent className='px-4 text-sm'>
        {error ? <p className='text-xs text-error'>{error}</p> : children}
      </CardContent>
    </Card>
  )
}

function Figure({ label, value, emphasis }: { label: string; value: string; emphasis?: 'warn' }) {
  return (
    <div className='min-w-0'>
      <p className='text-[11px] uppercase tracking-wide text-muted-foreground'>{label}</p>
      <p className={cn('truncate text-base font-semibold tabular-nums', emphasis === 'warn' && 'text-error')}>{value}</p>
    </div>
  )
}

function Empty({ children }: { children: ReactNode }) {
  return <p className='text-xs text-muted-foreground'>{children}</p>
}

function Row({ href, children }: { href?: string | null; children: ReactNode }) {
  const body = <div className='flex items-start justify-between gap-3 py-2'>{children}</div>
  return (
    <li className='border-t border-border first:border-t-0'>
      {href ? (
        <Link href={href} className='block rounded-sm hover:bg-muted/50 focus-visible:bg-muted/50'>
          {body}
        </Link>
      ) : (
        body
      )}
    </li>
  )
}

function activitySign(row: OverviewActivityRow) {
  return row.direction === 'OUT' ? '−' : row.direction === 'IN' ? '+' : ''
}

export function MemberOverview({
  access,
  overview,
}: {
  access: MemberOverviewAccess
  overview: MemberOverviewData
}) {
  const { sections } = access
  const { errors } = overview
  if (!Object.values(sections).some(Boolean)) return null

  return (
    <section aria-labelledby='member-overview-heading' className='mb-6'>
      <h3 id='member-overview-heading' className='mb-3 text-lg font-semibold'>
        Overview
      </h3>
      <div className='grid gap-4 md:grid-cols-2 2xl:grid-cols-3'>
        {sections.openItems ? (
          <OverviewCard title='Open items' Icon={Inbox} error={errors.openItems} testId='overview-open-items'>
            {overview.openItems ? (
              <ul>
                {overview.openItems.receipts ? (
                  <Row href={overview.openItems.receipts.href}>
                    <span>Receipts in review</span>
                    <span className='font-semibold tabular-nums'>{overview.openItems.receipts.count}</span>
                  </Row>
                ) : null}
                {overview.openItems.withdrawals ? (
                  <Row href={overview.openItems.withdrawals.href}>
                    <span>
                      Wallet withdrawal requests
                      {overview.openItems.withdrawals.count > 0 ? (
                        <span className='block text-xs text-muted-foreground'>
                          {naira(overview.openItems.withdrawals.amount)} held
                        </span>
                      ) : null}
                    </span>
                    <span className='font-semibold tabular-nums'>{overview.openItems.withdrawals.count}</span>
                  </Row>
                ) : null}
                {overview.openItems.profileChanges ? (
                  <Row href={overview.openItems.profileChanges.href}>
                    <span>Profile changes waiting</span>
                    <span className='font-semibold tabular-nums'>{overview.openItems.profileChanges.count}</span>
                  </Row>
                ) : null}
                {overview.openItems.recoveryCases ? (
                  <Row href={overview.openItems.recoveryCases.href}>
                    <span className={cn(overview.openItems.recoveryCases.count > 0 && 'text-error')}>
                      Open recovery cases
                    </span>
                    <span className='font-semibold tabular-nums'>{overview.openItems.recoveryCases.count}</span>
                  </Row>
                ) : null}
                {overview.openItems.recoveryCases?.cases.map((c) => (
                  <Row key={c.id} href={c.href}>
                    <span className='pl-3 text-xs text-muted-foreground'>Due {formatDay(c.dueDate)}</span>
                    <StatusTag status={c.status} />
                  </Row>
                ))}
              </ul>
            ) : null}
          </OverviewCard>
        ) : null}

        {sections.wallet ? (
          <OverviewCard title='Wallet' Icon={Wallet} error={errors.wallet} testId='overview-wallet'>
            {overview.wallet ? (
              <div className='space-y-3'>
                <div className='grid grid-cols-3 gap-2'>
                  <Figure label='Available' value={naira(overview.wallet.availableBalance)} />
                  <Figure label='Held' value={naira(overview.wallet.heldBalance)} />
                  <Figure label='Balance' value={naira(overview.wallet.totalBalance)} />
                </div>
                {overview.wallet.activity ? (
                  overview.wallet.activity.length ? (
                    <ul aria-label='Latest money activity'>
                      {overview.wallet.activity.map((a) => (
                        <Row key={`${a.direction}-${a.id}`}>
                          <span className='min-w-0'>
                            <span className='block truncate'>{a.label}</span>
                            <span className='block text-xs text-muted-foreground'>
                              {formatDay(a.occurredAt)} · {a.reference}
                            </span>
                          </span>
                          <span className='flex shrink-0 flex-col items-end gap-1'>
                            <span className='font-medium tabular-nums whitespace-nowrap'>
                              {activitySign(a)}
                              {naira(a.amount)}
                            </span>
                            <StatusTag status={a.status} />
                          </span>
                        </Row>
                      ))}
                    </ul>
                  ) : (
                    <Empty>No money activity yet.</Empty>
                  )
                ) : null}
              </div>
            ) : null}
          </OverviewCard>
        ) : null}

        {sections.savings ? (
          <OverviewCard
            title='Savings'
            Icon={PiggyBank}
            error={errors.savings}
            viewAll={overview.savings ? { href: overview.savings.viewAllHref } : null}
            testId='overview-savings'
          >
            {overview.savings ? (
              <div className='space-y-3'>
                <div className='grid grid-cols-2 gap-2'>
                  <Figure label='Open plans' value={String(overview.savings.openCount)} />
                  <Figure label='Total balance' value={naira(overview.savings.totalBalance)} />
                </div>
                {overview.savings.plans.length ? (
                  <ul>
                    {overview.savings.plans.map((p) => (
                      <Row key={p.id} href={`/admin/savings/accounts/${p.id}`}>
                        <span className='min-w-0'>
                          <span className='block truncate font-medium'>{p.title}</span>
                          <span className='block text-xs text-muted-foreground'>
                            {p.nextDueDate ? `Next due ${formatDay(p.nextDueDate)}` : p.maturityDate ? `Matures ${formatDay(p.maturityDate)}` : 'Nothing due'}
                            {p.overduePeriods > 0 ? (
                              <span className='text-error'> · {p.overduePeriods} overdue</span>
                            ) : null}
                          </span>
                        </span>
                        <span className='flex shrink-0 flex-col items-end gap-1'>
                          <span className='font-medium tabular-nums'>{naira(p.balance)}</span>
                          <StatusTag status={p.status} />
                        </span>
                      </Row>
                    ))}
                  </ul>
                ) : (
                  <Empty>
                    No open savings plans
                    {overview.savings.closedCount > 0 ? ` (${overview.savings.closedCount} closed)` : ''}.
                  </Empty>
                )}
              </div>
            ) : null}
          </OverviewCard>
        ) : null}

        {sections.loans ? (
          <OverviewCard
            title='Loans'
            Icon={HandCoins}
            error={errors.loans}
            viewAll={overview.loans ? { href: overview.loans.viewAllHref } : null}
            testId='overview-loans'
          >
            {overview.loans ? (
              <div className='space-y-3'>
                <div className='grid grid-cols-2 gap-2'>
                  <Figure label='Open loans' value={String(overview.loans.openCount)} />
                  <Figure
                    label='Outstanding'
                    value={naira(overview.loans.totalOutstanding)}
                    emphasis={overview.loans.loans.some((l) => l.overdueInstalments > 0) ? 'warn' : undefined}
                  />
                </div>
                {overview.loans.loans.length ? (
                  <ul>
                    {overview.loans.loans.map((l) => (
                      <Row key={l.id} href={`/admin/loans/${l.id}`}>
                        <span className='min-w-0'>
                          <span className='block font-medium tabular-nums'>{naira(l.principal)} loan</span>
                          <span className='block text-xs text-muted-foreground'>
                            {l.nextInstalment
                              ? `Instalment ${l.nextInstalment.number}: ${naira(l.nextInstalment.amount)} due ${formatDay(l.nextInstalment.dueDate)}`
                              : 'Nothing left to pay'}
                            {l.overdueInstalments > 0 ? (
                              <span className='text-error'> · {l.overdueInstalments} overdue</span>
                            ) : null}
                          </span>
                        </span>
                        <span className='flex shrink-0 flex-col items-end gap-1'>
                          <span className='font-medium tabular-nums'>{naira(l.outstanding)}</span>
                          <StatusTag status={l.status} />
                        </span>
                      </Row>
                    ))}
                  </ul>
                ) : (
                  <Empty>No active loans.</Empty>
                )}
                {overview.loans.applicationsInProgress > 0 ? (
                  <p className='text-xs text-muted-foreground'>
                    {overview.loans.applicationsInProgress} loan application
                    {overview.loans.applicationsInProgress === 1 ? '' : 's'} in progress.
                  </p>
                ) : null}
              </div>
            ) : null}
          </OverviewCard>
        ) : null}

        {sections.eajo ? (
          <OverviewCard
            title='E-ajo'
            Icon={Users}
            error={errors.eajo}
            viewAll={{ href: '/admin/eajo', label: 'Groups' }}
            testId='overview-eajo'
          >
            {overview.eajo ? (
              overview.eajo.participations.length ? (
                <ul>
                  {overview.eajo.participations.map((p) => (
                    <Row key={p.id} href={`/admin/eajo/${p.groupId}`}>
                      <span className='min-w-0'>
                        <span className='block truncate font-medium'>{p.groupTitle}</span>
                        <span className='block text-xs text-muted-foreground'>
                          Slot {p.slot} of {p.totalSlots}
                          {p.nextContributionDue ? ` · next due ${formatDay(p.nextContributionDue)}` : ''}
                          {p.overduePeriods > 0 ? <span className='text-error'> · {p.overduePeriods} overdue</span> : null}
                        </span>
                        <span className='block text-xs text-muted-foreground'>
                          Payout {naira(p.netPayout)}
                          {p.payoutStatus ? ` · ${humanise(p.payoutStatus).toLowerCase()}` : ''}
                          {p.payoutDueDate ? ` · ${formatDay(p.payoutDueDate)}` : ''}
                        </span>
                      </span>
                      <StatusTag status={p.status} />
                    </Row>
                  ))}
                </ul>
              ) : (
                <Empty>Not in any e-ajo group.</Empty>
              )
            ) : null}
          </OverviewCard>
        ) : null}

        {sections.guarantees ? (
          <OverviewCard title='Guarantees given' Icon={Handshake} error={errors.guarantees} testId='overview-guarantees'>
            {overview.guarantees ? (
              <div className='space-y-3'>
                <div className='grid grid-cols-2 gap-2'>
                  <Figure label='Live guarantees' value={String(overview.guarantees.count)} />
                  <Figure label='Savings reserved' value={naira(overview.guarantees.totalReserved)} />
                </div>
                {overview.guarantees.guarantees.length ? (
                  <ul>
                    {overview.guarantees.guarantees.map((g) => (
                      <Row key={g.id} href={g.href}>
                        <span className='min-w-0'>
                          <span className='block truncate font-medium'>{g.applicantName}</span>
                          <span className='block text-xs text-muted-foreground'>
                            {g.type === 'LOAN' ? 'Loan' : 'E-ajo'} · up to {naira(g.amount)} · {naira(g.reserved)} reserved
                          </span>
                        </span>
                        <StatusTag status={g.state} />
                      </Row>
                    ))}
                  </ul>
                ) : (
                  <Empty>This member is not guaranteeing anyone.</Empty>
                )}
                {overview.guarantees.usage && overview.guarantees.usage.length ? (
                  <div>
                    <p className='mb-1 flex items-center gap-1 text-xs font-medium'>
                      <AlertTriangle size={12} aria-hidden className='text-warning' />
                      Guarantor savings used (record only)
                    </p>
                    <ul>
                      {overview.guarantees.usage.map((u) => (
                        <Row key={u.id} href={u.caseHref}>
                          <span className='min-w-0 text-xs'>
                            <span className='block truncate'>
                              {u.role === 'GUARANTOR' ? `Paid for ${u.borrowerName}` : `Paid by ${u.guarantorName}`}
                            </span>
                            <span className='block text-muted-foreground'>
                              {u.label} · {formatDay(u.usedOn)}
                              {u.reversed ? ' · reversed' : ''}
                            </span>
                          </span>
                          <span className='text-xs font-medium tabular-nums'>{naira(u.amount)}</span>
                        </Row>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            ) : null}
          </OverviewCard>
        ) : null}
      </div>
    </section>
  )
}

export default MemberOverview
