'use client'

import React, { useCallback, useEffect, useRef, useState, useTransition } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import {
  ShieldCheck,
  Search,
  Calendar,
  ChevronLeft,
  ChevronRight,
  CheckCircle2,
  XCircle,
  Eye,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { ScrollableTable } from '@/components/ui/ScrollableTable'
import { UserRole } from '@/generated/prisma/enums'
import {
  AUDIT_CLASSIFICATION_OPTIONS,
  type AuditActionClass,
  type AuditClassificationFilter,
  getAuditEventClassLabel,
  parseAuditClassificationFilter,
} from '@/lib/domain/audit-classification'

export interface AuditEventItem {
  id: string
  action: string
  entityType: string
  entityId: string | null
  outcome: string
  metadata: unknown
  beforeState: unknown
  afterState: unknown
  correlationId: string | null
  ipHash: string | null
  userAgent: string | null
  isSingleOperator: boolean
  createdAt: string | Date
  actorRole: UserRole | null
  actor: {
    id: string
    name: string | null
    email: string
    role: UserRole
  } | null
  affectedUser: {
    id: string
    name: string | null
    email: string
    role: UserRole
    membership: {
      membershipNumber: string | null
    } | null
  } | null
}

export interface ActivityLogData {
  events: AuditEventItem[]
  total: number
  page: number
  pageSize: number
  totalPages: number
}

export interface ActivityLogFilters {
  search: string
  classification: AuditClassificationFilter
  outcome: string
  startDate: string
  endDate: string
}

interface ActivityLogClientProps {
  initialData: ActivityLogData
  initialFilters?: Partial<ActivityLogFilters>
}

export const SEARCH_DEBOUNCE_MS = 300

export function buildActivityLogHref(
  pathname: string,
  filters: ActivityLogFilters,
  page = 1,
): string {
  const params = new URLSearchParams()
  const trimmedSearch = filters.search.trim()
  if (trimmedSearch) params.set('q', trimmedSearch)
  if (filters.classification !== 'ALL') params.set('type', filters.classification)
  if (filters.outcome !== 'ALL') params.set('outcome', filters.outcome)
  if (filters.startDate) params.set('from', filters.startDate)
  if (filters.endDate) params.set('to', filters.endDate)
  if (page > 1) params.set('page', String(page))
  const qs = params.toString()
  return qs ? `${pathname}?${qs}` : pathname
}

const CLASSIFICATION_TEXT_STYLES: Record<AuditActionClass, string> = {
  MUTATION: 'text-emerald-700 dark:text-emerald-400',
  READ: 'text-slate-500 dark:text-slate-400',
  AUTH: 'text-blue-700 dark:text-blue-400',
}

const ATTEMPTED_CHANGE_TEXT_STYLE = 'text-amber-700 dark:text-amber-400'

function getActionBadgeColor(action: string): string {
  if (action.startsWith('AUTH.'))
    return 'bg-blue-100 text-blue-800 border-blue-200 dark:bg-blue-900/40 dark:text-blue-300'
  if (action.startsWith('ADMIN.') || action.startsWith('STAFF.'))
    return 'bg-purple-100 text-purple-800 border-purple-200 dark:bg-purple-900/40 dark:text-purple-300'
  if (action.startsWith('SECURITY.'))
    return 'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-900/40 dark:text-amber-300'
  if (
    action.startsWith('RECEIPT.') ||
    action.startsWith('PAYMENT.') ||
    action.startsWith('DISBURSEMENT.') ||
    action.startsWith('FINANCIAL.')
  )
    return 'bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-900/40 dark:text-emerald-300'
  if (action.startsWith('LOAN.') || action.startsWith('GUARANTEE.'))
    return 'bg-indigo-100 text-indigo-800 border-indigo-200 dark:bg-indigo-900/40 dark:text-indigo-300'
  if (action.startsWith('SAVINGS.'))
    return 'bg-teal-100 text-teal-800 border-teal-200 dark:bg-teal-900/40 dark:text-teal-300'
  if (action.startsWith('EAJO.'))
    return 'bg-cyan-100 text-cyan-800 border-cyan-200 dark:bg-cyan-900/40 dark:text-cyan-300'
  return 'bg-slate-100 text-slate-800 border-slate-200 dark:bg-slate-800 dark:text-slate-300'
}

export function ActivityLogClient({
  initialData,
  initialFilters,
}: ActivityLogClientProps) {
  const router = useRouter()
  const pathname = usePathname() || '/admin/activity'
  const [isPending, startTransition] = useTransition()

  const serverFilters: ActivityLogFilters = {
    search: initialFilters?.search ?? '',
    classification: parseAuditClassificationFilter(initialFilters?.classification),
    outcome: initialFilters?.outcome ?? 'ALL',
    startDate: initialFilters?.startDate ?? '',
    endDate: initialFilters?.endDate ?? '',
  }

  // Local input state keeps typing immediate while the URL updates after SEARCH_DEBOUNCE_MS.
  const [searchTerm, setSearchTerm] = useState(serverFilters.search)
  const [prevServerSearch, setPrevServerSearch] = useState(serverFilters.search)
  // The last search this field asked the server for. When the URL catches up with it, the
  // input is left alone: the user may have typed more while the request was in flight.
  const [requestedSearch, setRequestedSearch] = useState<string | null>(null)
  const [selectedEvent, setSelectedEvent] = useState<AuditEventItem | null>(null)
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const latestServerFiltersRef = useRef(serverFilters)

  if (prevServerSearch !== serverFilters.search) {
    setPrevServerSearch(serverFilters.search)
    if (serverFilters.search === requestedSearch) {
      setRequestedSearch(null)
    } else {
      // Changed from outside this field (back/forward, a link): show the URL's search.
      setSearchTerm(serverFilters.search)
    }
  }

  // Keep a ref to the latest server filters so the debounced callback never uses a stale closure.
  useEffect(() => {
    latestServerFiltersRef.current = serverFilters
  })

  // Clean up any pending debounce timer on unmount.
  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current)
      }
    }
  }, [])

  const clearPendingDebounce = useCallback(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
  }, [])

  const navigateWithFilters = useCallback(
    (nextFilters: ActivityLogFilters, page = 1, mode: 'replace' | 'push' = 'replace') => {
      const href = buildActivityLogHref(pathname, nextFilters, page)
      setRequestedSearch(nextFilters.search.trim())
      startTransition(() => {
        if (mode === 'push') {
          router.push(href, { scroll: false })
        } else {
          router.replace(href, { scroll: false })
        }
      })
    },
    [pathname, router],
  )

  const handleSearchChange = (value: string) => {
    setSearchTerm(value)
    clearPendingDebounce()
    debounceTimerRef.current = setTimeout(() => {
      const trimmed = value.trim()
      const current = latestServerFiltersRef.current
      if (trimmed === current.search) return
      navigateWithFilters(
        {
          ...current,
          search: trimmed,
        },
        1,
        'replace',
      )
    }, SEARCH_DEBOUNCE_MS)
  }

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      clearPendingDebounce()
      const trimmed = searchTerm.trim()
      if (trimmed !== serverFilters.search) {
        navigateWithFilters({ ...serverFilters, search: trimmed }, 1, 'replace')
      }
    }
  }

  const handleClearSearch = () => {
    clearPendingDebounce()
    setSearchTerm('')
    if (serverFilters.search !== '') {
      navigateWithFilters({ ...serverFilters, search: '' }, 1, 'replace')
    }
  }

  const handleFilterChange = (patch: Partial<ActivityLogFilters>) => {
    clearPendingDebounce()
    navigateWithFilters(
      {
        ...serverFilters,
        search: searchTerm.trim(),
        ...patch,
      },
      1,
      'replace',
    )
  }

  const handleResetFilters = () => {
    clearPendingDebounce()
    setSearchTerm('')
    navigateWithFilters(
      {
        search: '',
        classification: 'ALL',
        outcome: 'ALL',
        startDate: '',
        endDate: '',
      },
      1,
      'replace',
    )
  }

  const handlePageChange = (nextPage: number) => {
    clearPendingDebounce()
    navigateWithFilters(
      {
        ...serverFilters,
        search: searchTerm.trim(),
      },
      nextPage,
      'push',
    )
  }

  return (
    <div className='space-y-5'>
      {/* Header */}
      <div className='flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3 border-b border-border/50 pb-4'>
        <div>
          <div className='flex flex-wrap items-center gap-2'>
            <h1 className='text-xl sm:text-2xl font-bold tracking-tight text-foreground'>
              Immutable Activity &amp; Audit Log
            </h1>
            <Badge variant='outline' className='font-mono text-xs'>
              {initialData.total} Total Events
            </Badge>
          </div>
          <p className='text-sm text-muted-foreground mt-1'>
            Tamper-proof, append-only chronological record of all
            administrative, authentication, and financial operations.
          </p>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className='bg-card border border-border/50 rounded-xl p-3.5 sm:p-4 shadow-sm space-y-3'>
        <div
          role='search'
          className='grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5 sm:gap-3'
        >
          <div className='sm:col-span-2 lg:col-span-5 relative'>
            <Search className='absolute left-3 top-2.5 h-4 w-4 text-muted-foreground pointer-events-none' />
            <Input
              aria-label='Search activity log by action, record, staff or member name or email, or correlation ID'
              title='Search activity log by action, record, staff or member name or email, or correlation ID'
              placeholder='Search action, user or ID…'
              value={searchTerm}
              onChange={(e) => handleSearchChange(e.target.value)}
              onKeyDown={handleSearchKeyDown}
              className='pl-9 pr-8 h-9 text-sm'
            />
            {searchTerm ? (
              <button
                type='button'
                aria-label='Clear search'
                onClick={handleClearSearch}
                className='absolute right-2.5 top-2.5 text-muted-foreground hover:text-foreground'
              >
                <X className='h-4 w-4' />
              </button>
            ) : null}
          </div>

          <div className='lg:col-span-3'>
            <select
              aria-label='Filter by activity type'
              value={serverFilters.classification}
              onChange={(e) =>
                handleFilterChange({
                  classification: parseAuditClassificationFilter(e.target.value),
                })
              }
              className='w-full h-9 rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
            >
              {AUDIT_CLASSIFICATION_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className='lg:col-span-2'>
            <select
              aria-label='Filter by outcome'
              value={serverFilters.outcome}
              onChange={(e) => handleFilterChange({ outcome: e.target.value })}
              className='w-full h-9 rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
            >
              <option value='ALL'>All outcomes</option>
              <option value='SUCCESS'>Success</option>
              <option value='FAILURE'>Failure</option>
              <option value='DENIED'>Denied</option>
              <option value='BLOCKED'>Blocked</option>
            </select>
          </div>

          <div className='sm:col-span-2 lg:col-span-2 flex items-center'>
            <Button
              type='button'
              variant='outline'
              size='sm'
              onClick={handleResetFilters}
              className='w-full h-9'
              disabled={isPending}
            >
              Reset
            </Button>
          </div>
        </div>

        <div className='flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-3 pt-2.5 border-t border-border/30 text-xs'>
          <div className='flex items-center gap-1.5 text-muted-foreground shrink-0'>
            <Calendar className='w-3.5 h-3.5' />
            <span>Date range:</span>
          </div>
          <div className='grid grid-cols-[1fr_auto_1fr] sm:flex items-center gap-2'>
            <input
              type='date'
              aria-label='Start date'
              value={serverFilters.startDate}
              onChange={(e) => handleFilterChange({ startDate: e.target.value })}
              className='h-8 w-full sm:w-auto rounded border border-input bg-background px-2 text-xs'
            />
            <span className='text-muted-foreground text-center'>to</span>
            <input
              type='date'
              aria-label='End date'
              value={serverFilters.endDate}
              onChange={(e) => handleFilterChange({ endDate: e.target.value })}
              className='h-8 w-full sm:w-auto rounded border border-input bg-background px-2 text-xs'
            />
          </div>
          {isPending ? (
            <span className='text-muted-foreground sm:ml-auto'>Updating…</span>
          ) : null}
        </div>
      </div>

      {/* Main Table / Mobile Cards */}
      <div className='bg-card border border-border/50 rounded-xl overflow-hidden shadow-sm'>
        {/* Mobile stacked list */}
        <div
          className={`divide-y divide-border/50 md:hidden transition-opacity ${isPending ? 'opacity-60' : ''}`}
        >
          {initialData.events.length === 0 ? (
            <div className='p-10 text-center text-xs text-muted-foreground italic'>
              No activity audit events found matching your criteria.
            </div>
          ) : (
            initialData.events.map((evt) => {
              const dateStr = new Date(evt.createdAt).toLocaleString('en-NG', {
                dateStyle: 'medium',
                timeStyle: 'short',
              })
              const classLabel = getAuditEventClassLabel(evt.action, evt.outcome)

              return (
                <div key={evt.id} className='p-3.5 space-y-2 text-xs'>
                  <div className='flex items-start justify-between gap-2'>
                    <div className='min-w-0'>
                      <span
                        className={`inline-block max-w-full truncate px-1.5 py-0.5 rounded text-[11px] font-mono font-medium border ${getActionBadgeColor(
                          evt.action,
                        )}`}
                      >
                        {evt.action}
                      </span>
                      <div
                        className={`text-[10px] font-medium mt-0.5 ${
                          classLabel.attempted
                            ? ATTEMPTED_CHANGE_TEXT_STYLE
                            : CLASSIFICATION_TEXT_STYLES[classLabel.actionClass]
                        }`}
                      >
                        {classLabel.label}
                      </div>
                    </div>
                    {evt.outcome === 'SUCCESS' ? (
                      <span className='inline-flex items-center gap-1 text-emerald-600 font-semibold text-[11px] shrink-0'>
                        <CheckCircle2 className='w-3.5 h-3.5' />
                        SUCCESS
                      </span>
                    ) : (
                      <span className='inline-flex items-center gap-1 text-rose-600 font-semibold text-[11px] shrink-0'>
                        <XCircle className='w-3.5 h-3.5' />
                        {evt.outcome}
                      </span>
                    )}
                  </div>

                  <div className='grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]'>
                    <div className='min-w-0'>
                      <span className='text-muted-foreground block text-[10px]'>Actor</span>
                      <span className='font-medium text-foreground block truncate'>
                        {evt.actor ? evt.actor.name || evt.actor.email : 'System Job'}
                      </span>
                    </div>
                    <div className='min-w-0 text-right'>
                      <span className='text-muted-foreground block text-[10px]'>Entity</span>
                      <span className='font-medium text-foreground block truncate'>{evt.entityType}</span>
                    </div>
                    {evt.affectedUser ? (
                      <div className='col-span-2 min-w-0'>
                        <span className='text-muted-foreground'>Target: </span>
                        <span className='font-medium text-foreground'>
                          {evt.affectedUser.name || 'Member'}
                        </span>{' '}
                        <span className='font-mono text-muted-foreground'>
                          ({evt.affectedUser.membership?.membershipNumber || evt.affectedUser.email})
                        </span>
                      </div>
                    ) : null}
                  </div>

                  <div className='flex items-center justify-between gap-2 pt-1.5 border-t border-border/40'>
                    <div className='flex items-center gap-1.5 min-w-0'>
                      <span className='font-mono text-[11px] text-muted-foreground truncate'>{dateStr}</span>
                      {evt.isSingleOperator ? (
                        <Badge variant='destructive' className='text-[10px] font-bold shrink-0'>
                          OVERRIDE
                        </Badge>
                      ) : null}
                    </div>
                    <Button
                      variant='ghost'
                      size='sm'
                      onClick={() => setSelectedEvent(evt)}
                      className='h-7 px-2 text-xs font-semibold text-primary shrink-0'
                    >
                      <Eye className='w-3.5 h-3.5 mr-1' />
                      View
                    </Button>
                  </div>
                </div>
              )
            })
          )}
        </div>

        {/* Desktop table */}
        <div className='hidden md:block'>
          <ScrollableTable>
            <table className='w-full text-xs text-left border-collapse'>
              <thead>
                <tr className='bg-muted/50 border-b border-border/60 text-muted-foreground font-semibold'>
                  <th className='px-2 py-2.5 whitespace-nowrap'>Timestamp</th>
                  <th className='px-2 py-2.5 whitespace-nowrap'>Action</th>
                  <th className='px-2 py-2.5'>Actor</th>
                  <th className='px-2 py-2.5'>Target</th>
                  <th className='px-2 py-2.5'>Entity</th>
                  <th className='px-2 py-2.5 text-center whitespace-nowrap'>Outcome</th>
                  <th className='px-2 py-2.5 text-center whitespace-nowrap'>Dual</th>
                  <th className='px-2 py-2.5 text-right whitespace-nowrap'>Details</th>
                </tr>
              </thead>
              <tbody
                className={`divide-y divide-border/40 transition-opacity ${isPending ? 'opacity-60' : ''}`}
              >
                {initialData.events.length === 0 ? (
                  <tr>
                    <td
                      colSpan={8}
                      className='p-12 text-center text-muted-foreground italic'
                    >
                      No activity audit events found matching your criteria.
                    </td>
                  </tr>
                ) : (
                  initialData.events.map((evt) => {
                    const dateStr = new Date(evt.createdAt).toLocaleString(
                      'en-NG',
                      {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      },
                    )
                    const classLabel = getAuditEventClassLabel(evt.action, evt.outcome)

                    return (
                      <tr
                        key={evt.id}
                        className='hover:bg-muted/30 transition-colors'
                      >
                        <td className='px-2 py-2.5 whitespace-nowrap font-mono text-[11px] text-muted-foreground'>
                          {dateStr}
                        </td>

                        <td className='px-2 py-2.5 whitespace-nowrap'>
                          <span
                            className={`inline-block px-1.5 py-0.5 rounded text-[11px] font-mono font-medium border ${getActionBadgeColor(
                              evt.action,
                            )}`}
                          >
                            {evt.action}
                          </span>
                          <div
                            className={`text-[10px] font-medium mt-0.5 ${
                              classLabel.attempted
                                ? ATTEMPTED_CHANGE_TEXT_STYLE
                                : CLASSIFICATION_TEXT_STYLES[classLabel.actionClass]
                            }`}
                          >
                            {classLabel.label}
                          </div>
                        </td>

                        <td className='px-2 py-2.5 max-w-[155px]'>
                          {evt.actor ? (
                            <div className='min-w-0'>
                              <div className='font-medium text-foreground truncate'>
                                {evt.actor.name || 'Staff User'}
                              </div>
                              <div className='text-[11px] text-muted-foreground font-mono truncate'>
                                {evt.actor.email} ({evt.actor.role})
                              </div>
                            </div>
                          ) : (
                            <span className='text-muted-foreground italic'>
                              System Job
                            </span>
                          )}
                        </td>

                        <td className='px-2 py-2.5 max-w-[135px]'>
                          {evt.affectedUser ? (
                            <div className='min-w-0'>
                              <div className='font-medium text-foreground truncate'>
                                {evt.affectedUser.name || 'Member'}
                              </div>
                              <div className='text-[11px] text-muted-foreground font-mono truncate'>
                                {evt.affectedUser.membership?.membershipNumber ||
                                  evt.affectedUser.email}
                              </div>
                            </div>
                          ) : (
                            <span className='text-muted-foreground'>-</span>
                          )}
                        </td>

                        <td className='px-2 py-2.5 max-w-[125px] whitespace-nowrap'>
                          <div className='font-medium truncate'>{evt.entityType}</div>
                          {evt.entityId ? (
                            <div className='text-[10px] text-muted-foreground font-mono truncate'>
                              {evt.entityId}
                            </div>
                          ) : null}
                        </td>

                        <td className='px-2 py-2.5 text-center whitespace-nowrap'>
                          {evt.outcome === 'SUCCESS' ? (
                            <span className='inline-flex items-center gap-1 text-emerald-600 font-semibold text-[11px]'>
                              <CheckCircle2 className='w-3.5 h-3.5' />
                              SUCCESS
                            </span>
                          ) : (
                            <span className='inline-flex items-center gap-1 text-rose-600 font-semibold text-[11px]'>
                              <XCircle className='w-3.5 h-3.5' />
                              {evt.outcome}
                            </span>
                          )}
                        </td>

                        <td className='px-2 py-2.5 text-center whitespace-nowrap'>
                          {evt.isSingleOperator ? (
                            <Badge
                              variant='destructive'
                              className='text-[10px] font-bold'
                            >
                              OVERRIDE
                            </Badge>
                          ) : (
                            <span className='text-muted-foreground text-[11px]'>
                              -
                            </span>
                          )}
                        </td>

                        <td className='px-2 py-2.5 text-right whitespace-nowrap'>
                          <Button
                            variant='ghost'
                            size='sm'
                            onClick={() => setSelectedEvent(evt)}
                            className='h-7 px-2 text-xs font-semibold text-primary'
                          >
                            <Eye className='w-3.5 h-3.5 mr-1' />
                            View
                          </Button>
                        </td>
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </ScrollableTable>
        </div>

        {/* Safe Pagination Controls */}
        <div className='p-3 border-t border-border/50 flex flex-col sm:flex-row justify-between items-center gap-3 bg-muted/20 text-xs'>
          <div className='text-muted-foreground'>
            Showing Page{' '}
            <span className='font-semibold text-foreground'>
              {initialData.page}
            </span>{' '}
            of{' '}
            <span className='font-semibold text-foreground'>
              {Math.max(1, initialData.totalPages)}
            </span>{' '}
            ({initialData.total} records)
          </div>

          <div className='flex items-center gap-2'>
            <Button
              variant='outline'
              size='sm'
              onClick={() => handlePageChange(initialData.page - 1)}
              disabled={initialData.page <= 1 || isPending}
              className='h-8 px-2 text-xs'
            >
              <ChevronLeft className='w-3.5 h-3.5 mr-1' />
              Previous
            </Button>
            <Button
              variant='outline'
              size='sm'
              onClick={() => handlePageChange(initialData.page + 1)}
              disabled={initialData.page >= initialData.totalPages || isPending}
              className='h-8 px-2 text-xs'
            >
              Next
              <ChevronRight className='w-3.5 h-3.5 ml-1' />
            </Button>
          </div>
        </div>
      </div>

      {/* Inspect Event Modal (full-height sheet on phones) */}
      {selectedEvent ? (
        <div
          role='dialog'
          aria-modal='true'
          aria-labelledby='audit-event-modal-title'
          className='fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm p-0 sm:p-4'
        >
          <div className='bg-background border border-border rounded-t-2xl rounded-b-none sm:rounded-xl shadow-xl max-w-2xl w-full h-[94dvh] sm:h-auto sm:max-h-[85vh] overflow-hidden flex flex-col animate-in fade-in zoom-in-95'>
            {/* Modal Header */}
            <div className='p-4 border-b border-border flex justify-between items-center bg-muted/40 shrink-0'>
              <div className='flex items-center gap-2'>
                <ShieldCheck className='w-5 h-5 text-primary' />
                <h3
                  id='audit-event-modal-title'
                  className='font-bold text-base text-foreground'
                >
                  Audit Event Payload Details
                </h3>
              </div>
              <Button
                variant='ghost'
                size='sm'
                aria-label='Close modal'
                onClick={() => setSelectedEvent(null)}
                className='h-8 w-8 p-0 rounded-full'
              >
                <X className='w-4 h-4' />
              </Button>
            </div>

            {/* Modal Content */}
            <div className='flex-1 min-h-0 p-4 sm:p-5 overflow-y-auto space-y-4 text-xs font-mono'>
              <div className='grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 bg-muted/30 rounded-lg'>
                <div>
                  <span className='text-muted-foreground block text-[10px] uppercase font-sans'>
                    Event ID
                  </span>
                  <span className='text-foreground select-all break-all'>
                    {selectedEvent.id}
                  </span>
                </div>
                <div>
                  <span className='text-muted-foreground block text-[10px] uppercase font-sans'>
                    Correlation ID
                  </span>
                  <span className='text-foreground select-all break-all'>
                    {selectedEvent.correlationId || 'N/A'}
                  </span>
                </div>
                <div>
                  <span className='text-muted-foreground block text-[10px] uppercase font-sans'>
                    Activity Type
                  </span>
                  <span className='text-foreground font-sans'>
                    {getAuditEventClassLabel(selectedEvent.action, selectedEvent.outcome).label}
                  </span>
                </div>
                <div>
                  <span className='text-muted-foreground block text-[10px] uppercase font-sans'>
                    Timestamp
                  </span>
                  <span className='text-foreground'>
                    {new Date(selectedEvent.createdAt).toISOString()}
                  </span>
                </div>
                <div className='sm:col-span-2'>
                  <span className='text-muted-foreground block text-[10px] uppercase font-sans'>
                    IP Hash
                  </span>
                  <span className='text-foreground select-all break-all block'>
                    {selectedEvent.ipHash || 'N/A'}
                  </span>
                </div>
              </div>

              {selectedEvent.metadata ? (
                <div>
                  <span className='text-xs font-bold font-sans uppercase text-muted-foreground block mb-1'>
                    Safe Metadata
                  </span>
                  <pre className='p-3 bg-muted/50 border border-border/40 rounded-lg overflow-x-auto text-[11px] text-foreground'>
                    {JSON.stringify(selectedEvent.metadata, null, 2)}
                  </pre>
                </div>
              ) : null}

              {selectedEvent.beforeState ? (
                <div>
                  <span className='text-xs font-bold font-sans uppercase text-muted-foreground block mb-1'>
                    Before State
                  </span>
                  <pre className='p-3 bg-muted/50 border border-border/40 rounded-lg overflow-x-auto text-[11px] text-foreground'>
                    {JSON.stringify(selectedEvent.beforeState, null, 2)}
                  </pre>
                </div>
              ) : null}

              {selectedEvent.afterState ? (
                <div>
                  <span className='text-xs font-bold font-sans uppercase text-muted-foreground block mb-1'>
                    After State
                  </span>
                  <pre className='p-3 bg-muted/50 border border-border/40 rounded-lg overflow-x-auto text-[11px] text-foreground'>
                    {JSON.stringify(selectedEvent.afterState, null, 2)}
                  </pre>
                </div>
              ) : null}
            </div>

            {/* Modal Footer */}
            <div className='px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:pb-3 border-t border-border bg-muted/20 flex justify-end shrink-0'>
              <Button
                variant='outline'
                size='sm'
                onClick={() => setSelectedEvent(null)}
              >
                Close
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
