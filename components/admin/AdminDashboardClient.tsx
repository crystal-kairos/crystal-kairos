'use client'

import React from 'react'
import {
  AlertTriangle,
  Receipt,
  Coins,
  Users,
  ArrowRight,
  TrendingUp,
  ListTodo,
  CircleDollarSign,
  CheckCircle2,
  XCircle,
} from 'lucide-react'
import Link from 'next/link'
import { Card } from '../ui/card'
import { Button } from '../ui/button'
import { formatDashboardEventTime, shortEntityId } from '@/lib/domain/admin-dashboard'

export interface RecentAdminAction {
  id: string
  timestamp: Date | string
  adminName: string
  action: string
  entityType: string
  entityId: string | null
  affectedMember: string | null
  outcome: string
  href: string
}

export interface AdminDashboardStats {
  pendingReceiptsCount: number
  disbursementsDueCount: number
  activeMembersCount: number
  newMembersCount: number
  activeGroupsCount: number
  pendingApplicationsCount: number
  pendingProfileChangesCount: number
  /** `null` when the signed-in staff member may not read the audit log. */
  recentActions: RecentAdminAction[] | null
}

interface AdminDashboardClientProps {
  stats: AdminDashboardStats
}

interface StatCardProps {
  href: string
  label: string
  value: number
  hint: React.ReactNode
  icon: React.ReactNode
  iconClassName: string
  valueClassName: string
  hoverClassName: string
}

const StatCard = ({ href, label, value, hint, icon, iconClassName, valueClassName, hoverClassName }: StatCardProps) => (
  <Link href={href} className="block min-w-0">
    <Card
      className={`bg-surface-container-lowest border border-outline-variant/15 rounded-lg p-3 sm:p-5 shadow-sm flex flex-col justify-between gap-1 h-full sm:min-h-32 transition-all duration-200 cursor-pointer group ${hoverClassName}`}
    >
      <div className="flex justify-between items-start gap-2">
        <span className="text-[10px] text-muted-foreground uppercase tracking-wider font-semibold leading-tight">
          {label}
        </span>
        <div
          className={`w-7 h-7 sm:w-8 sm:h-8 shrink-0 rounded flex items-center justify-center group-hover:scale-110 transition-transform ${iconClassName}`}
        >
          {icon}
        </div>
      </div>
      <div className="flex flex-col sm:flex-row sm:items-baseline gap-0.5 sm:gap-1.5 mt-1 sm:mt-2 min-w-0">
        <span className={`text-2xl sm:text-3xl font-extrabold font-mono leading-none ${valueClassName}`}>{value}</span>
        <span className="text-[10px] text-muted-foreground font-semibold leading-tight">{hint}</span>
      </div>
    </Card>
  </Link>
)

interface QueueRowProps {
  href: string
  label: string
  count: number
  countClassName?: string
}

const QueueRow = ({ href, label, count, countClassName = 'text-on-primary' }: QueueRowProps) => (
  <Link
    href={href}
    className="flex justify-between items-center gap-3 bg-white/5 p-2.5 rounded border border-white/10 backdrop-blur-sm hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-on-primary transition-colors"
  >
    <span className="text-[11px] font-semibold text-on-primary/90">{label}</span>
    <span className="flex items-center gap-2">
      <span className={`text-sm font-bold font-mono ${countClassName}`}>{count}</span>
      <span className="text-xs font-bold text-on-primary underline-offset-2 hover:underline">
        Review &rarr;
      </span>
    </span>
  </Link>
)

const OutcomeLabel = ({ outcome }: { outcome: string }) =>
  outcome === 'SUCCESS' ? (
    <span className="inline-flex items-center gap-1 text-success font-semibold text-[10px]">
      <CheckCircle2 className="w-3.5 h-3.5" />
      SUCCESS
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 text-error font-semibold text-[10px]">
      <XCircle className="w-3.5 h-3.5" />
      {outcome}
    </span>
  )

export const AdminDashboardClient = ({ stats }: AdminDashboardClientProps) => {
  const payoutsLabel = stats.disbursementsDueCount === 1 ? 'payout is' : 'payouts are'

  return (
    <div className="flex flex-col gap-6 w-full py-2">
      {/* 1. Money waiting to go out */}
      {stats.disbursementsDueCount > 0 && (
        <div className="bg-error-container border-l border-error p-4 rounded-md flex flex-wrap items-start gap-3 shadow-sm animate-in fade-in slide-in-from-top-4 duration-300">
          <AlertTriangle className="w-5 h-5 text-error shrink-0 mt-0.5" />
          <div className="flex-1 min-w-48">
            <h3 className="text-xs font-bold text-error uppercase tracking-wider">Payouts waiting</h3>
            <p className="text-xs text-foreground mt-1 leading-relaxed">
              <span className="font-bold">{stats.disbursementsDueCount}</span> {payoutsLabel} waiting to be approved or
              paid.
            </p>
          </div>
          <Button asChild variant="ghost" className="text-xs font-bold text-error hover:underline p-0 h-auto cursor-pointer hover:bg-transparent">
            <Link href="/admin/disbursements">Review now</Link>
          </Button>
        </div>
      )}

      {/* 2. Dashboard title */}
      <div>
        <h2 className="text-2xl font-bold font-heading text-primary leading-tight">System Overview</h2>
        <p className="text-muted-foreground text-xs mt-1">
          Near-live metrics and activity for the cooperative network (refreshes automatically while this tab is open).
        </p>
      </div>

      {/* 3. Summary cards: 2 × 2 on phones, 4 across on large screens */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4" aria-label="Summary">
        <StatCard
          href="/admin/verification"
          label="Pending receipts"
          value={stats.pendingReceiptsCount}
          hint="awaiting review"
          icon={<Receipt className="w-4.5 h-4.5" />}
          iconClassName="bg-warning-container text-warning"
          valueClassName="text-warning"
          hoverClassName="hover:border-warning/50"
        />
        <StatCard
          href="/admin/disbursements"
          label="Payouts waiting"
          value={stats.disbursementsDueCount}
          hint="to approve or pay"
          icon={<CircleDollarSign className="w-4.5 h-4.5" />}
          iconClassName="bg-error-container text-error"
          valueClassName="text-error"
          hoverClassName="hover:border-error/50"
        />
        <StatCard
          href="/admin/members"
          label="Active members"
          value={stats.activeMembersCount}
          hint={
            stats.newMembersCount > 0 ? (
              <span className="text-success inline-flex items-center gap-0.5">
                <TrendingUp className="w-3.5 h-3.5" />
                <span>+{stats.newMembersCount} approved this week</span>
              </span>
            ) : (
              'approved members'
            )
          }
          icon={<Users className="w-4.5 h-4.5" />}
          iconClassName="bg-primary/10 text-primary"
          valueClassName="text-primary"
          hoverClassName="hover:border-primary/50"
        />
        <StatCard
          href="/admin/eajo"
          label="Active e-ajo groups"
          value={stats.activeGroupsCount}
          hint="running cycles"
          icon={<Coins className="w-4.5 h-4.5" />}
          iconClassName="bg-surface-container text-muted-foreground"
          valueClassName="text-primary"
          hoverClassName="hover:border-muted-foreground/50"
        />
      </section>

      {/* 4. Recent admin actions & verification queue */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
        {stats.recentActions ? (
          <div className="lg:col-span-2 min-w-0 bg-surface-container-lowest border border-outline-variant/10 rounded-xl shadow-sm overflow-hidden flex flex-col">
            <div className="p-4 border-b border-outline-variant/15 flex justify-between items-center gap-3 bg-surface-container-low/50">
              <h3 className="font-bold text-sm text-primary uppercase tracking-wide">Recent Admin Actions</h3>
              <Button asChild variant="ghost" className="text-xs font-bold text-primary hover:underline hover:bg-transparent flex items-center gap-1 p-0 h-auto cursor-pointer">
                <Link href="/admin/activity?type=MUTATION">
                  <span>View full log</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </Button>
            </div>

            {stats.recentActions.length === 0 ? (
              <p className="p-8 text-center text-xs text-muted-foreground font-medium italic">
                No staff actions that changed data yet.
              </p>
            ) : (
              <>
                <div
                  className="hidden md:grid grid-cols-[7rem_minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1.2fr)_5.5rem] gap-3 px-4 py-2.5 bg-primary text-on-primary text-xs opacity-95"
                  aria-hidden="true"
                >
                  <span>Time</span>
                  <span>Staff</span>
                  <span>Action</span>
                  <span>Target</span>
                  <span className="text-center">Outcome</span>
                </div>
                <ul className="divide-y divide-outline-variant/15 text-xs" data-testid="recent-admin-actions">
                  {stats.recentActions.map((item) => {
                    const target = shortEntityId(item.entityId)
                    return (
                      <li key={item.id}>
                        <Link
                          href={item.href}
                          title="Open this event in the activity log"
                          className="grid grid-cols-[minmax(0,1fr)_auto] md:grid-cols-[7rem_minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1.2fr)_5.5rem] gap-x-3 gap-y-1 px-4 py-3 hover:bg-surface-container-low focus-visible:bg-surface-container-low transition-colors"
                        >
                          <span className="order-2 md:order-none text-right md:text-left whitespace-nowrap text-muted-foreground">
                            {formatDashboardEventTime(item.timestamp)}
                          </span>
                          <span className="order-3 md:order-none col-span-2 md:col-span-1 truncate font-semibold text-primary">
                            {item.adminName}
                          </span>
                          <span className="order-1 md:order-none truncate font-mono font-medium text-primary">
                            {item.action}
                          </span>
                          <span className="order-4 md:order-none col-span-2 md:col-span-1 min-w-0 truncate text-muted-foreground">
                            <span className="text-primary">{item.entityType}</span>
                            {target ? <span className="font-mono"> · {target}</span> : null}
                            {item.affectedMember ? <span> · {item.affectedMember}</span> : null}
                          </span>
                          <span className="hidden md:flex justify-center">
                            <OutcomeLabel outcome={item.outcome} />
                          </span>
                        </Link>
                      </li>
                    )
                  })}
                </ul>
              </>
            )}
          </div>
        ) : null}

        <div className="relative overflow-hidden rounded-xl bg-primary-container p-5 text-on-primary shadow-md border border-outline-variant/15">
          <div className="absolute -right-6 -top-6 w-32 h-32 bg-primary blur-2xl rounded-full opacity-40 pointer-events-none" />

          <h3 className="font-bold text-sm text-on-primary mb-2 relative z-10 flex items-center gap-1.5 font-heading">
            <ListTodo className="w-5 h-5 text-on-primary" />
            <span>Verification Queue</span>
          </h3>

          <p className="text-xs text-on-primary/85 mb-4 relative z-10 leading-relaxed">
            Payment receipts, membership applications and profile changes waiting for staff review.
          </p>

          <div className="space-y-2 relative z-10">
            <QueueRow
              href="/admin/verification"
              label="Payment Receipts"
              count={stats.pendingReceiptsCount}
              countClassName="text-warning"
            />
            <QueueRow
              href="/admin/members?status=pending"
              label="Pending Applications"
              count={stats.pendingApplicationsCount}
            />
            <QueueRow
              href="/admin/profile-changes"
              label="Profile Changes"
              count={stats.pendingProfileChangesCount}
            />
          </div>

          <Button asChild className="w-full mt-4 bg-on-primary text-primary hover:bg-surface-container-low py-2 h-9 text-xs font-bold rounded-sm relative z-10 cursor-pointer shadow-sm">
            <Link href="/admin/verification">Start queue processing</Link>
          </Button>
        </div>
      </section>
    </div>
  )
}
export default AdminDashboardClient
