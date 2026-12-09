'use client'

import React, { useState, useTransition } from 'react'
import {
  ProfileChangeStatus,
  ProfileChangeType,
} from '@/generated/prisma/enums'
import {
  approveProfileChangeRequestAction,
  rejectProfileChangeRequestAction,
} from '@/models/admin/profile-change-actions'
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { HorizontalScrollStrip } from '@/components/ui/HorizontalScrollStrip'
import { ScrollableTable } from '@/components/ui/ScrollableTable'
import {
  CheckCircle2,
  XCircle,
  Clock,
  User,
  Landmark,
  Heart,
  ShieldAlert,
  ArrowRight,
  Search,
  RefreshCw,
  FileText,
  AlertTriangle,
} from 'lucide-react'
import { toast } from 'sonner'
import { useRouter } from 'next/navigation'
import { useStepUp } from '@/components/auth/StepUpDialog'
import {
  BANK_NAME_POLICY_LABELS,
  MIN_NAME_OVERRIDE_REASON_LENGTH,
  type BankNamePolicy,
} from '@/lib/domain/bank-name-policy'
import { NEXT_OF_KIN_NAME_WARNING_STAFF } from '@/lib/domain/next-of-kin'

/** Redacted snapshot shape shown to reviewers (full account numbers are never sent). */
export interface ProfileChangeValueView {
  bankName?: string
  accountName?: string
  accountNumberMasked?: string
  name?: string
  relationship?: string
  phoneNumber?: string
  nameMatch?: { isMatch: boolean; similarityScore?: number; policy?: BankNamePolicy }
  /** NEXT_OF_KIN (UF-13): bank code present = account resolved with the bank. */
  bankCode?: string
  /** NEXT_OF_KIN (UF-13): `false` = the account name shares no name with the next of kin. */
  nameSharesToken?: boolean
}

export interface ProfileChangeRequestItem {
  id: string
  userId: string
  changeType: ProfileChangeType
  previousValue: ProfileChangeValueView | null
  proposedValue: ProfileChangeValueView | null
  status: ProfileChangeStatus
  submittedAt: Date | string
  reviewedAt: Date | string | null
  reviewedById: string | null
  rejectionReason: string | null
  bankNamePolicy?: BankNamePolicy
  requiresNamePolicyOverride?: boolean
  namePolicyReason?: string
  user: {
    id: string
    name: string
    email: string
    role?: string
  }
  reviewedBy?: {
    id: string
    name: string
    email: string
  } | null
}

interface ProfileChangeReviewQueueProps {
  initialRequests: ProfileChangeRequestItem[]
  currentAdminId: string
  initialStats?: {
    pending: number
    approved: number
    rejected: number
    cancelled: number
    total: number
  }
}

export const ProfileChangeReviewQueue: React.FC<ProfileChangeReviewQueueProps> = ({
  initialRequests,
  currentAdminId,
  initialStats,
}) => {
  const router = useRouter()
  const { withStepUp, stepUpDialog } = useStepUp()
  const [requests, setRequests] = useState<ProfileChangeRequestItem[]>(initialRequests)
  // router.refresh() re-renders the page with new `initialRequests`; take them over so the
  // Refresh button (and approve/reject) show the server's current list.
  const [syncedRequests, setSyncedRequests] = useState(initialRequests)
  if (syncedRequests !== initialRequests) {
    setSyncedRequests(initialRequests)
    setRequests(initialRequests)
  }
  const [isRefreshing, startRefresh] = useTransition()
  const [statusFilter, setStatusFilter] = useState<string>('PENDING')
  const [typeFilter, setTypeFilter] = useState<string>('ALL')
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedRequest, setSelectedRequest] = useState<ProfileChangeRequestItem | null>(null)

  // Rejection modal state
  const [rejectModalOpen, setRejectModalOpen] = useState(false)
  const [rejectionReason, setRejectionReason] = useState('')
  const [isProcessing, setIsProcessing] = useState(false)

  // Approval modal state (including UF-09 name-policy override reason)
  const [approveModalOpen, setApproveModalOpen] = useState(false)
  const [nameOverrideReason, setNameOverrideReason] = useState('')

  // Read-only details for already-reviewed requests
  const [detailsModalOpen, setDetailsModalOpen] = useState(false)

  // Filtered requests
  const filteredRequests = requests.filter((req) => {
    const matchesStatus = statusFilter === 'ALL' || req.status === statusFilter
    const matchesType = typeFilter === 'ALL' || req.changeType === typeFilter
    const q = searchQuery.toLowerCase().trim()
    const matchesSearch =
      !q ||
      req.user.name.toLowerCase().includes(q) ||
      req.user.email.toLowerCase().includes(q) ||
      req.id.toLowerCase().includes(q)

    return matchesStatus && matchesType && matchesSearch
  })

  // Compute live stats from state if not passed or after optimistic actions
  const stats = {
    pending: requests.filter((r) => r.status === ProfileChangeStatus.PENDING).length,
    approved: requests.filter((r) => r.status === ProfileChangeStatus.APPROVED).length,
    rejected: requests.filter((r) => r.status === ProfileChangeStatus.REJECTED).length,
    total: requests.length,
  }

  const handleApprove = async () => {
    if (!selectedRequest) return

    if (selectedRequest.userId === currentAdminId) {
      toast.error('Separation of duties: You cannot approve your own profile change request.')
      return
    }

    const needsOverride = Boolean(selectedRequest.requiresNamePolicyOverride)
    const trimmedOverride = nameOverrideReason.trim()
    if (needsOverride && trimmedOverride.length < MIN_NAME_OVERRIDE_REASON_LENGTH) {
      toast.error(
        `Enter a written override reason of at least ${MIN_NAME_OVERRIDE_REASON_LENGTH} characters.`,
      )
      return
    }

    setIsProcessing(true)
    const result = needsOverride
      ? await withStepUp(() =>
          approveProfileChangeRequestAction(selectedRequest.id, {
            nameOverrideReason: trimmedOverride,
          }),
        )
      : await approveProfileChangeRequestAction(selectedRequest.id)
    setIsProcessing(false)

    if (result.success) {
      toast.success('Profile change request approved and applied.')
      setRequests((prev) =>
        prev.map((r) =>
          r.id === selectedRequest.id
            ? { ...r, status: ProfileChangeStatus.APPROVED, reviewedAt: new Date().toISOString() }
            : r,
        ),
      )
      setApproveModalOpen(false)
      setNameOverrideReason('')
      setSelectedRequest(null)
      router.refresh()
    } else if (result.code !== 'STEP_UP_REQUIRED') {
      toast.error(result.error || 'Failed to approve request.')
    }
  }

  const handleReject = async () => {
    if (!selectedRequest) return

    if (selectedRequest.userId === currentAdminId) {
      toast.error('Separation of duties: You cannot reject your own profile change request.')
      return
    }

    if (!rejectionReason.trim() || rejectionReason.trim().length < 3) {
      toast.error('Please enter a clear rejection reason (minimum 3 characters).')
      return
    }

    setIsProcessing(true)
    const result = await rejectProfileChangeRequestAction(
      selectedRequest.id,
      rejectionReason.trim(),
    )
    setIsProcessing(false)

    if (result.success) {
      toast.success('Profile change request rejected.')
      setRequests((prev) =>
        prev.map((r) =>
          r.id === selectedRequest.id
            ? {
                ...r,
                status: ProfileChangeStatus.REJECTED,
                reviewedAt: new Date().toISOString(),
                rejectionReason: rejectionReason.trim(),
              }
            : r,
        ),
      )
      setRejectModalOpen(false)
      setRejectionReason('')
      setSelectedRequest(null)
      router.refresh()
    } else {
      toast.error(result.error || 'Failed to reject request.')
    }
  }

  const renderTypeBadge = (type: ProfileChangeType) => {
    switch (type) {
      case ProfileChangeType.PRIMARY_BANK:
        return (
          <Badge variant='outline' className='bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/30 text-[10px] flex items-center gap-1 font-medium'>
            <Landmark className='w-3 h-3' /> Primary Bank Account
          </Badge>
        )
      case ProfileChangeType.NEXT_OF_KIN:
        return (
          <Badge variant='outline' className='bg-rose-500/10 text-rose-600 dark:text-rose-400 border-rose-500/30 text-[10px] flex items-center gap-1 font-medium'>
            <Heart className='w-3 h-3' /> Next of Kin
          </Badge>
        )
      case ProfileChangeType.BANK_DETAILS:
        return (
          <Badge variant='outline' className='bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-500/30 text-[10px] flex items-center gap-1 font-medium'>
            <Landmark className='w-3 h-3' /> Bank Account Details
          </Badge>
        )
      default:
        return <Badge variant='outline'>{type}</Badge>
    }
  }

  const renderStatusBadge = (status: ProfileChangeStatus) => {
    switch (status) {
      case ProfileChangeStatus.PENDING:
        return (
          <Badge className='bg-amber-500/15 text-amber-700 dark:text-amber-400 border border-amber-500/30 text-[10px] font-medium'>
            <Clock className='w-3 h-3 mr-1 inline' /> Pending Review
          </Badge>
        )
      case ProfileChangeStatus.APPROVED:
        return (
          <Badge className='bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30 text-[10px] font-medium'>
            <CheckCircle2 className='w-3 h-3 mr-1 inline' /> Approved
          </Badge>
        )
      case ProfileChangeStatus.REJECTED:
        return (
          <Badge className='bg-rose-500/15 text-rose-700 dark:text-rose-400 border border-rose-500/30 text-[10px] font-medium'>
            <XCircle className='w-3 h-3 mr-1 inline' /> Rejected
          </Badge>
        )
      case ProfileChangeStatus.CANCELLED:
        return (
          <Badge variant='outline' className='text-muted-foreground text-[10px] font-medium'>
            Cancelled
          </Badge>
        )
    }
  }

  return (
    <div className='flex flex-col gap-6 max-w-7xl mx-auto'>
      {stepUpDialog}
      {/* Page Header */}
      <div className='flex flex-col sm:flex-row sm:items-center justify-between gap-4'>
        <div>
          <h1 className='text-2xl font-bold tracking-tight'>Profile Change Review Queue</h1>
          <p className='text-muted-foreground text-sm mt-0.5'>
            Review and govern sensitive member profile alterations including receiving bank accounts and Next of Kin.
          </p>
        </div>
        <Button
          variant='outline'
          size='sm'
          onClick={() => startRefresh(() => router.refresh())}
          disabled={isRefreshing}
          className='gap-1.5 self-start sm:self-auto cursor-pointer rounded-lg text-xs'
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
          {isRefreshing ? 'Refreshing...' : 'Refresh'}
        </Button>
      </div>

      {/* Metrics Row */}
      <div className='grid grid-cols-2 md:grid-cols-4 gap-4'>
        <Card className='rounded-lg shadow-none border bg-card'>
          <CardContent className='p-4 flex items-center justify-between'>
            <div>
              <p className='text-xs text-muted-foreground font-medium'>Pending Review</p>
              <p className='text-2xl font-bold text-amber-600 dark:text-amber-400 mt-1'>{stats.pending}</p>
            </div>
            <div className='w-10 h-10 rounded-full bg-amber-500/10 flex items-center justify-center text-amber-600'>
              <Clock className='w-5 h-5' />
            </div>
          </CardContent>
        </Card>

        <Card className='rounded-lg shadow-none border bg-card'>
          <CardContent className='p-4 flex items-center justify-between'>
            <div>
              <p className='text-xs text-muted-foreground font-medium'>Approved Changes</p>
              <p className='text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1'>{stats.approved}</p>
            </div>
            <div className='w-10 h-10 rounded-full bg-emerald-500/10 flex items-center justify-center text-emerald-600'>
              <CheckCircle2 className='w-5 h-5' />
            </div>
          </CardContent>
        </Card>

        <Card className='rounded-lg shadow-none border bg-card'>
          <CardContent className='p-4 flex items-center justify-between'>
            <div>
              <p className='text-xs text-muted-foreground font-medium'>Rejected</p>
              <p className='text-2xl font-bold text-rose-600 dark:text-rose-400 mt-1'>{stats.rejected}</p>
            </div>
            <div className='w-10 h-10 rounded-full bg-rose-500/10 flex items-center justify-center text-rose-600'>
              <XCircle className='w-5 h-5' />
            </div>
          </CardContent>
        </Card>

        <Card className='rounded-lg shadow-none border bg-card'>
          <CardContent className='p-4 flex items-center justify-between'>
            <div>
              <p className='text-xs text-muted-foreground font-medium'>Total Requests</p>
              <p className='text-2xl font-bold text-foreground mt-1'>{stats.total}</p>
            </div>
            <div className='w-10 h-10 rounded-full bg-primary/10 flex items-center justify-center text-primary'>
              <FileText className='w-5 h-5' />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Filter and Search Bar */}
      <Card className='rounded-lg shadow-none border'>
        <CardContent className='p-4 flex flex-col lg:flex-row gap-3 items-stretch lg:items-center justify-between'>
          <div className='flex flex-col sm:flex-row sm:items-center gap-2 min-w-0'>
            <HorizontalScrollStrip activeKey={statusFilter} label='Filter by request status' contentClassName='gap-0'>
              <div className='inline-flex bg-muted p-0.5 rounded-md shrink-0'>
                {(['PENDING', 'APPROVED', 'REJECTED', 'ALL'] as const).map((tab) => (
                  <button
                    key={tab}
                    type='button'
                    aria-pressed={statusFilter === tab}
                    onClick={() => setStatusFilter(tab)}
                    className={`shrink-0 whitespace-nowrap px-3 py-1.5 text-xs font-medium rounded-sm transition-colors cursor-pointer ${
                      statusFilter === tab
                        ? 'bg-background text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {tab === 'ALL' ? 'All' : tab.charAt(0) + tab.slice(1).toLowerCase()}
                  </button>
                ))}
              </div>
            </HorizontalScrollStrip>

            <HorizontalScrollStrip activeKey={typeFilter} label='Filter by change type' contentClassName='gap-0'>
              <div className='inline-flex bg-muted p-0.5 rounded-md shrink-0'>
                {(['ALL', 'PRIMARY_BANK', 'NEXT_OF_KIN'] as const).map((tab) => (
                  <button
                    key={tab}
                    type='button'
                    aria-pressed={typeFilter === tab}
                    onClick={() => setTypeFilter(tab)}
                    className={`shrink-0 whitespace-nowrap px-3 py-1.5 text-xs font-medium rounded-sm transition-colors cursor-pointer ${
                      typeFilter === tab
                        ? 'bg-background text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {tab === 'ALL' ? 'All Types' : tab === 'PRIMARY_BANK' ? 'Primary Bank' : 'Next of Kin'}
                  </button>
                ))}
              </div>
            </HorizontalScrollStrip>
          </div>

          <div className='relative w-full lg:w-64 shrink-0'>
            <Search className='w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground' />
            <Input
              aria-label='Search requests by member name or email, or by request ID'
              title='Search requests by member name or email, or by request ID'
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder='Search member or email…'
              className='pl-8.5 h-9 text-xs rounded-md'
            />
          </div>
        </CardContent>
      </Card>

      {/* Stacked mobile cards */}
      <div className='space-y-3 md:hidden'>
        {filteredRequests.length === 0 ? (
          <Card className='rounded-lg shadow-none border p-8 text-center text-xs text-muted-foreground'>
            No profile change requests found matching current filters.
          </Card>
        ) : (
          filteredRequests.map((req) => {
            const isOwnRequest = req.userId === currentAdminId
            const proposed = req.proposedValue
            const previous = req.previousValue

            return (
              <Card key={req.id} className='rounded-lg shadow-none border p-3.5 space-y-2.5 text-xs'>
                <div className='flex items-start justify-between gap-2'>
                  <div className='min-w-0'>
                    <div className='font-medium text-foreground truncate'>{req.user.name}</div>
                    <div className='text-[11px] text-muted-foreground truncate'>{req.user.email}</div>
                    {isOwnRequest && (
                      <span className='text-[10px] text-amber-600 font-medium'>
                        (Your Own Request - Review Restricted)
                      </span>
                    )}
                  </div>
                  {renderStatusBadge(req.status)}
                </div>

                <div className='flex flex-wrap items-center justify-between gap-2'>
                  {renderTypeBadge(req.changeType)}
                  <span className='text-[11px] text-muted-foreground'>
                    {new Date(req.submittedAt).toLocaleDateString('en-GB', {
                      day: 'numeric',
                      month: 'short',
                      year: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>

                <div className='rounded-md bg-muted/40 p-2.5 space-y-1'>
                  {req.changeType === ProfileChangeType.PRIMARY_BANK && (
                    <>
                      <div className='flex flex-wrap items-center gap-1.5 text-xs'>
                        <span className='text-muted-foreground'>
                          {previous?.bankName ? `${previous.bankName} (${previous.accountNumberMasked})` : 'None'}
                        </span>
                        <ArrowRight className='w-3 h-3 text-primary shrink-0' />
                        <span className='font-medium text-foreground'>
                          {proposed?.bankName} ({proposed?.accountNumberMasked})
                        </span>
                      </div>
                      {req.requiresNamePolicyOverride && (
                        <span className='text-[10px] text-error font-medium flex items-center gap-1'>
                          <AlertTriangle className='w-3 h-3 shrink-0' /> Fails bank name policy (override required)
                        </span>
                      )}
                    </>
                  )}
                  {req.changeType === ProfileChangeType.NEXT_OF_KIN && (
                    <div className='flex flex-wrap items-center gap-1.5 text-xs'>
                      <span className='text-muted-foreground'>
                        {previous?.name ? `${previous.name} (${previous.relationship})` : 'New'}
                      </span>
                      <ArrowRight className='w-3 h-3 text-primary shrink-0' />
                      <span className='font-medium text-foreground'>
                        {proposed?.name} ({proposed?.relationship})
                      </span>
                    </div>
                  )}
                  {req.changeType === ProfileChangeType.BANK_DETAILS && (
                    <>
                      <div className='flex flex-wrap items-center gap-1.5 text-xs'>
                        <span className='text-muted-foreground'>
                          {previous?.bankName} ({previous?.accountNumberMasked})
                        </span>
                        <ArrowRight className='w-3 h-3 text-primary shrink-0' />
                        <span className='font-medium text-foreground'>
                          {proposed?.bankName} ({proposed?.accountNumberMasked})
                        </span>
                      </div>
                      {(req.requiresNamePolicyOverride ||
                        (proposed?.nameMatch && proposed.nameMatch.isMatch === false)) && (
                        <span className='text-[10px] text-error font-medium flex items-center gap-1'>
                          <AlertTriangle className='w-3 h-3 shrink-0' /> Account name does not match member name
                        </span>
                      )}
                    </>
                  )}
                </div>

                <div className='flex items-center justify-end gap-2 pt-2 border-t border-border/60'>
                  {req.status === ProfileChangeStatus.PENDING ? (
                    <>
                      <Button
                        size='sm'
                        variant='outline'
                        onClick={() => {
                          setSelectedRequest(req)
                          setNameOverrideReason('')
                          setApproveModalOpen(true)
                        }}
                        disabled={isOwnRequest}
                        className='h-8 px-3 text-xs text-emerald-600 hover:text-emerald-700 hover:bg-emerald-500/10 border-emerald-500/30'
                      >
                        Approve
                      </Button>
                      <Button
                        size='sm'
                        variant='outline'
                        onClick={() => {
                          setSelectedRequest(req)
                          setRejectModalOpen(true)
                        }}
                        disabled={isOwnRequest}
                        className='h-8 px-3 text-xs text-rose-600 hover:text-rose-700 hover:bg-rose-500/10 border-rose-500/30'
                      >
                        Reject
                      </Button>
                    </>
                  ) : (
                    <Button
                      size='sm'
                      variant='ghost'
                      onClick={() => {
                        setSelectedRequest(req)
                        setDetailsModalOpen(true)
                      }}
                      className='h-8 px-3 text-xs text-muted-foreground hover:text-foreground'
                    >
                      Details
                    </Button>
                  )}
                </div>
              </Card>
            )
          })
        )}
      </div>

      {/* Desktop Requests Table */}
      <Card className='hidden md:block rounded-lg shadow-none border overflow-hidden'>
        <ScrollableTable>
          <table className='w-full text-left text-xs'>
            <thead className='bg-muted/50 border-b text-muted-foreground font-semibold uppercase tracking-wider text-[11px]'>
              <tr>
                <th className='py-3 px-4'>Member</th>
                <th className='py-3 px-4'>Change Type</th>
                <th className='py-3 px-4'>Summary of Proposed Change</th>
                <th className='py-3 px-4'>Submitted At</th>
                <th className='py-3 px-4'>Status</th>
                <th className='py-3 px-4 text-right'>Action</th>
              </tr>
            </thead>
            <tbody className='divide-y divide-outline-variant/10'>
              {filteredRequests.length === 0 ? (
                <tr>
                  <td colSpan={6} className='py-12 text-center text-muted-foreground'>
                    No profile change requests found matching current filters.
                  </td>
                </tr>
              ) : (
                filteredRequests.map((req) => {
                  const isOwnRequest = req.userId === currentAdminId
                  const proposed = req.proposedValue
                  const previous = req.previousValue

                  return (
                    <tr key={req.id} className='hover:bg-muted/30 transition-colors'>
                      <td className='py-3 px-4'>
                        <div className='flex flex-col'>
                          <span className='font-medium text-foreground'>{req.user.name}</span>
                          <span className='text-[11px] text-muted-foreground'>{req.user.email}</span>
                          {isOwnRequest && (
                            <span className='text-[10px] text-amber-600 font-medium'>
                              (Your Own Request - Review Restricted)
                            </span>
                          )}
                        </div>
                      </td>

                      <td className='py-3 px-4'>
                        {renderTypeBadge(req.changeType)}
                      </td>

                      <td className='py-3 px-4 max-w-xs'>
                        {req.changeType === ProfileChangeType.PRIMARY_BANK && (
                          <div className='flex flex-col gap-0.5'>
                            <div className='flex items-center gap-1.5 text-xs truncate'>
                              <span className='text-muted-foreground truncate'>
                                {previous?.bankName ? `${previous.bankName} (${previous.accountNumberMasked})` : 'None'}
                              </span>
                              <ArrowRight className='w-3 h-3 text-primary shrink-0' />
                              <span className='font-medium text-foreground truncate'>
                                {proposed?.bankName} ({proposed?.accountNumberMasked})
                              </span>
                            </div>
                            {req.requiresNamePolicyOverride && (
                              <span className='text-[10px] text-error font-medium flex items-center gap-1'>
                                <AlertTriangle className='w-3 h-3 shrink-0' /> Fails current bank name policy (override required)
                              </span>
                            )}
                          </div>
                        )}

                        {req.changeType === ProfileChangeType.NEXT_OF_KIN && (
                          <div className='flex flex-col gap-0.5'>
                            <div className='flex items-center gap-1.5 text-xs truncate'>
                              <span className='text-muted-foreground truncate'>
                                {previous?.name ? `${previous.name} (${previous.relationship})` : 'New'}
                              </span>
                              <ArrowRight className='w-3 h-3 text-primary shrink-0' />
                              <span className='font-medium text-foreground truncate'>
                                {proposed?.name} ({proposed?.relationship})
                              </span>
                            </div>
                            {proposed?.accountName && (
                              <span className='text-[11px] text-muted-foreground truncate'>
                                {proposed.bankName} ({proposed.accountNumberMasked}) · {proposed.accountName}
                              </span>
                            )}
                            {req.status === ProfileChangeStatus.PENDING && !proposed?.bankCode ? (
                              <span className='text-[10px] text-error font-medium flex items-center gap-1'>
                                <AlertTriangle className='w-3 h-3 shrink-0' /> Account not checked with the bank: reject and ask the member to resubmit
                              </span>
                            ) : proposed?.nameSharesToken === false ? (
                              <span className='text-[10px] text-warning font-medium flex items-center gap-1'>
                                <AlertTriangle className='w-3 h-3 shrink-0' /> {NEXT_OF_KIN_NAME_WARNING_STAFF}
                              </span>
                            ) : null}
                          </div>
                        )}

                        {req.changeType === ProfileChangeType.BANK_DETAILS && (
                          <div className='flex flex-col gap-0.5'>
                            <div className='flex items-center gap-1.5 text-xs truncate'>
                              <span className='text-muted-foreground truncate'>
                                {previous?.bankName} ({previous?.accountNumberMasked})
                              </span>
                              <ArrowRight className='w-3 h-3 text-primary shrink-0' />
                              <span className='font-medium text-foreground truncate'>
                                {proposed?.bankName} ({proposed?.accountNumberMasked})
                              </span>
                            </div>
                            {(req.requiresNamePolicyOverride ||
                              (proposed?.nameMatch && proposed.nameMatch.isMatch === false)) && (
                              <span className='text-[10px] text-error font-medium flex items-center gap-1'>
                                <AlertTriangle className='w-3 h-3 shrink-0' /> Account name does not match member name
                              </span>
                            )}
                          </div>
                        )}
                      </td>

                      <td className='py-3 px-4 text-muted-foreground'>
                        {new Date(req.submittedAt).toLocaleDateString('en-GB', {
                          day: 'numeric',
                          month: 'short',
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </td>

                      <td className='py-3 px-4'>
                        {renderStatusBadge(req.status)}
                      </td>

                      <td className='py-3 px-4 text-right'>
                        {req.status === ProfileChangeStatus.PENDING ? (
                          <div className='flex items-center justify-end gap-1.5'>
                            <Button
                              size='sm'
                              variant='outline'
                              onClick={() => {
                                setSelectedRequest(req)
                                setNameOverrideReason('')
                                setApproveModalOpen(true)
                              }}
                              disabled={isOwnRequest}
                              className='h-7 px-2.5 text-xs text-emerald-600 hover:text-emerald-700 hover:bg-emerald-500/10 border-emerald-500/30'
                            >
                              Approve
                            </Button>
                            <Button
                              size='sm'
                              variant='outline'
                              onClick={() => {
                                setSelectedRequest(req)
                                setRejectModalOpen(true)
                              }}
                              disabled={isOwnRequest}
                              className='h-7 px-2.5 text-xs text-rose-600 hover:text-rose-700 hover:bg-rose-500/10 border-rose-500/30'
                            >
                              Reject
                            </Button>
                          </div>
                        ) : (
                          <Button
                            size='sm'
                            variant='ghost'
                            onClick={() => {
                              setSelectedRequest(req)
                              setDetailsModalOpen(true)
                            }}
                            className='h-7 px-2.5 text-xs text-muted-foreground hover:text-foreground'
                          >
                            Details
                          </Button>
                        )}
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </ScrollableTable>
      </Card>

      {/* Approve Confirmation Modal */}
      <Dialog
        open={approveModalOpen}
        onOpenChange={(open) => {
          setApproveModalOpen(open)
          if (!open) setNameOverrideReason('')
        }}
      >
        <DialogContent mobileSheet className='sm:max-w-md'>
          <DialogHeader>
            <DialogTitle className='flex items-center gap-2 text-emerald-600'>
              <CheckCircle2 className='w-5 h-5' /> Approve Profile Change
            </DialogTitle>
            <DialogDescription>
              Are you sure you want to approve this request? Once approved, the changes will be applied to the member&apos;s active profile in an atomic transaction.
            </DialogDescription>
          </DialogHeader>

          <DialogBody>
            {selectedRequest && (
              <div className='bg-muted/50 p-3.5 rounded-lg text-xs flex flex-col gap-2 border'>
                <div className='flex justify-between gap-2'>
                  <span className='text-muted-foreground'>Member:</span>
                  <span className='font-semibold text-right'>{selectedRequest.user.name} ({selectedRequest.user.email})</span>
                </div>
                <div className='flex justify-between gap-2'>
                  <span className='text-muted-foreground'>Change Type:</span>
                  <span className='font-semibold'>{selectedRequest.changeType}</span>
                </div>

                {selectedRequest.changeType === ProfileChangeType.PRIMARY_BANK && (
                  <div className='mt-2 pt-2 border-t flex flex-col gap-1'>
                    <span className='text-muted-foreground font-medium'>New Primary Bank:</span>
                    <div className='bg-background p-2 rounded border text-foreground flex flex-col gap-0.5'>
                      <span className='font-mono'>
                        {selectedRequest.proposedValue?.bankName} — {selectedRequest.proposedValue?.accountNumberMasked}
                      </span>
                      {selectedRequest.proposedValue?.accountName && (
                        <span className='font-semibold uppercase'>
                          {selectedRequest.proposedValue.accountName}
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {selectedRequest.changeType === ProfileChangeType.BANK_DETAILS && (
                  <div className='mt-2 pt-2 border-t flex flex-col gap-1'>
                    <span className='text-muted-foreground font-medium'>Current Details:</span>
                    <div className='bg-background p-2 rounded border text-muted-foreground font-mono'>
                      {selectedRequest.previousValue?.bankName} — {selectedRequest.previousValue?.accountNumberMasked}
                    </div>
                    <span className='text-muted-foreground font-medium mt-1'>New Details (resolved by bank):</span>
                    <div className='bg-background p-2 rounded border text-foreground flex flex-col gap-0.5'>
                      <span className='font-mono'>
                        {selectedRequest.proposedValue?.bankName} — {selectedRequest.proposedValue?.accountNumberMasked}
                      </span>
                      <span className='font-semibold uppercase'>{selectedRequest.proposedValue?.accountName}</span>
                    </div>
                  </div>
                )}

                {selectedRequest.changeType === ProfileChangeType.NEXT_OF_KIN && (
                  <div className='mt-2 pt-2 border-t flex flex-col gap-1'>
                    <span className='text-muted-foreground font-medium'>New Next of Kin:</span>
                    <div className='bg-background p-2 rounded border text-foreground flex flex-col gap-0.5'>
                      <span className='font-semibold'>{selectedRequest.proposedValue?.name} ({selectedRequest.proposedValue?.relationship})</span>
                      <span className='text-muted-foreground'>Phone: {selectedRequest.proposedValue?.phoneNumber}</span>
                      <span className='text-muted-foreground'>Bank: {selectedRequest.proposedValue?.bankName} ({selectedRequest.proposedValue?.accountNumberMasked})</span>
                    </div>
                  </div>
                )}

                {selectedRequest.requiresNamePolicyOverride && (
                  <div className='mt-2 pt-2 border-t flex flex-col gap-2'>
                    <div className='rounded-md border border-error/40 bg-error-container/20 p-2.5 text-error flex items-start gap-2'>
                      <AlertTriangle className='w-4 h-4 shrink-0 mt-0.5' />
                      <div className='space-y-1'>
                        <p className='font-semibold'>
                          Bank name-match override required (
                          {BANK_NAME_POLICY_LABELS[selectedRequest.bankNamePolicy ?? 'PARTIAL']} policy)
                        </p>
                        <p className='leading-relaxed'>
                          {selectedRequest.namePolicyReason ||
                            'The resolved account name does not match the member’s registered name.'}{' '}
                          Approving requires a written reason (at least {MIN_NAME_OVERRIDE_REASON_LENGTH}{' '}
                          characters) and step-up verification.
                        </p>
                      </div>
                    </div>
                    <div className='space-y-1'>
                      <Label htmlFor='name-override-reason' className='text-xs font-semibold'>
                        Written override reason
                      </Label>
                      <Textarea
                        id='name-override-reason'
                        rows={3}
                        value={nameOverrideReason}
                        onChange={(e) => setNameOverrideReason(e.target.value)}
                        placeholder='Explain why this mismatched bank account is verified and approved (min 10 characters)...'
                        className='text-xs'
                      />
                      <p className='text-[11px] text-muted-foreground'>
                        {nameOverrideReason.trim().length} / {MIN_NAME_OVERRIDE_REASON_LENGTH} characters minimum
                      </p>
                    </div>
                  </div>
                )}
              </div>
            )}
          </DialogBody>

          <DialogFooter className='gap-2 sm:gap-0'>
            <Button
              variant='ghost'
              size='sm'
              onClick={() => setApproveModalOpen(false)}
              disabled={isProcessing}
            >
              Cancel
            </Button>
            <Button
              size='sm'
              onClick={handleApprove}
              disabled={
                isProcessing ||
                (Boolean(selectedRequest?.requiresNamePolicyOverride) &&
                  nameOverrideReason.trim().length < MIN_NAME_OVERRIDE_REASON_LENGTH)
              }
              className='bg-emerald-600 hover:bg-emerald-700 text-white'
            >
              {isProcessing
                ? 'Applying change...'
                : selectedRequest?.requiresNamePolicyOverride
                  ? 'Override & approve'
                  : 'Confirm & apply'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reviewed Request Details */}
      <Dialog
        open={detailsModalOpen}
        onOpenChange={(val) => {
          setDetailsModalOpen(val)
          if (!val) setSelectedRequest(null)
        }}
      >
        <DialogContent mobileSheet className='sm:max-w-md'>
          <DialogHeader>
            <DialogTitle className='flex items-center gap-2'>
              <FileText className='w-5 h-5' /> Change request details
            </DialogTitle>
            <DialogDescription>Recorded outcome of this profile change request.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            {selectedRequest && (
              <div className='bg-muted/50 p-3.5 rounded-lg text-xs flex flex-col gap-2 border'>
                <div className='flex justify-between gap-2'>
                  <span className='text-muted-foreground'>Member:</span>
                  <span className='font-semibold text-right'>{selectedRequest.user.name}</span>
                </div>
                <div className='flex justify-between gap-2'>
                  <span className='text-muted-foreground'>Type:</span>
                  {renderTypeBadge(selectedRequest.changeType)}
                </div>
                <div className='flex justify-between gap-2'>
                  <span className='text-muted-foreground'>Status:</span>
                  {renderStatusBadge(selectedRequest.status)}
                </div>
                <div className='flex justify-between gap-2'>
                  <span className='text-muted-foreground'>Submitted:</span>
                  <span>{new Date(selectedRequest.submittedAt).toLocaleString('en-GB')}</span>
                </div>
                {selectedRequest.reviewedAt && (
                  <div className='flex justify-between gap-2'>
                    <span className='text-muted-foreground'>Reviewed:</span>
                    <span className='text-right'>
                      {new Date(selectedRequest.reviewedAt).toLocaleString('en-GB')}
                      {selectedRequest.reviewedBy ? ` by ${selectedRequest.reviewedBy.name}` : ''}
                    </span>
                  </div>
                )}
                {selectedRequest.rejectionReason && (
                  <div className='flex flex-col gap-1 pt-2 border-t'>
                    <span className='text-muted-foreground'>Rejection reason:</span>
                    <span className='text-rose-600 dark:text-rose-400'>{selectedRequest.rejectionReason}</span>
                  </div>
                )}
              </div>
            )}
          </DialogBody>
          <DialogFooter>
            <Button
              variant='outline'
              size='sm'
              onClick={() => {
                setDetailsModalOpen(false)
                setSelectedRequest(null)
              }}
            >
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reject Reason Modal */}
      <Dialog open={rejectModalOpen} onOpenChange={setRejectModalOpen}>
        <DialogContent mobileSheet className='sm:max-w-md'>
          <DialogHeader>
            <DialogTitle className='flex items-center gap-2 text-rose-600'>
              <AlertTriangle className='w-5 h-5' /> Reject Profile Change
            </DialogTitle>
            <DialogDescription>
              State the reason for rejecting this change. The reason will be recorded and presented to the member.
            </DialogDescription>
          </DialogHeader>

          <DialogBody>
            <div className='flex flex-col gap-2'>
              <Label htmlFor='rejectReason' className='text-xs font-semibold'>
                Rejection Reason <span className='text-rose-500'>*</span>
              </Label>
              <Textarea
                id='rejectReason'
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
                placeholder='e.g., Name on bank account does not match registered profile identity; contact proof invalid.'
                rows={3}
                className='text-xs'
              />
            </div>
          </DialogBody>

          <DialogFooter className='gap-2 sm:gap-0'>
            <Button
              variant='ghost'
              size='sm'
              onClick={() => {
                setRejectModalOpen(false)
                setRejectionReason('')
              }}
              disabled={isProcessing}
            >
              Cancel
            </Button>
            <Button
              variant='destructive'
              size='sm'
              onClick={handleReject}
              disabled={isProcessing || !rejectionReason.trim()}
            >
              {isProcessing ? 'Rejecting...' : 'Confirm rejection'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
