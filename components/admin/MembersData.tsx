'use client'

import { Gender, MembershipStatus } from '@/generated/prisma/enums'
import { getAllMembers } from '@/models/members/query'
import {
  AllMembersQueryParams,
  MemberTableColumns,
} from '@/types/members.interface'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { columns } from '../tables/membersColumns'
import { useSearchParams } from 'next/navigation'
import TablePagination from '../molecules/TablePagination'
import DataTable from '../molecules/DataTable'
import { useTranslation } from 'react-i18next'
import { RowSelectionState, SortingState } from '@tanstack/react-table'
import MembersFilterUI from './MembersFilterUI'
import { Button } from '../ui/button'
import { Checkbox } from '../ui/checkbox'
import StatusChip from '../molecules/StatusChip'
import { MembershipNumber } from '../members/MembershipNumber'
import { formatDate } from '@/lib/domain/format-date'
import Link from 'next/link'
import { UserPlus } from 'lucide-react'
import { format } from 'date-fns'
import { toast } from 'sonner'

const statusEnumMap: Record<string, MembershipStatus> = {
  pending: MembershipStatus.PENDING,
  approved: MembershipStatus.APPROVED,
  rejected: MembershipStatus.REJECTED,
  expired: MembershipStatus.EXPIRED,
}

const statusMap = (status: string): MembershipStatus | null => {
  return statusEnumMap[status.toLowerCase()] ?? null
}

const genderEnumMap: Record<string, Gender> = {
  male: Gender.MALE,
  female: Gender.FEMALE,
}

const genderMap = (gender: string): Gender | null => {
  return genderEnumMap[gender.toLowerCase()] ?? null
}

function formatDateParam(date: Date | undefined): string | undefined {
  if (!date || Number.isNaN(date.getTime())) return undefined
  return format(date, 'yyyy-MM-dd')
}

function parseFilenameFromDisposition(
  header: string | null,
  fallback: string,
): string {
  if (!header) return fallback
  const match = /filename="?([^"]+)"?/i.exec(header)
  return match?.[1] || fallback
}

interface MembersDataProps {
  canCreateMembers?: boolean
  canExportMembers?: boolean
}

const MembersData = ({
  canCreateMembers = false,
  canExportMembers = false,
}: MembersDataProps) => {
  const params = useSearchParams()
  const [members, setMembers] = useState<MemberTableColumns[]>([])
  const [page, setPage] = useState(Number(params.get('page')) || 1)
  const [size, setSize] = useState(Number(params.get('size')) || 10)
  const [loading, setLoading] = useState(true)
  const [isDownloading, setIsDownloading] = useState(false)
  const [meta, setMeta] = useState<{
    total: number
    page: number
    pageSize: number
    totalPages: number
  }>({
    total: 0,
    page: 1,
    pageSize: 10,
    totalPages: 1,
  })
  const { t } = useTranslation('admin-members')
  const rawStatus = params.get('status')
  const rawGender = params.get('gender')
  const rawCreatedFrom = params.get('createdFrom')
  const rawCreatedTo = params.get('createdTo')
  const rawSearch = params.get('search') ?? ''

  const [status, setStatus] = useState<MembershipStatus | null>(
    rawStatus ? statusMap(rawStatus) : null,
  )
  const [gender, setGender] = useState<Gender | null>(
    rawGender ? genderMap(rawGender) : null,
  )
  // UF-07: default sort is newest first (createdAt desc).
  const [sorting, setSorting] = useState<SortingState>([
    { id: 'createdAt', desc: true },
  ])
  const [searchInput, setSearchInput] = useState(rawSearch)
  const [debouncedSearch, setDebouncedSearch] = useState(rawSearch)
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({})
  const [createdFrom, setCreatedFrom] = useState<Date | undefined>(
    rawCreatedFrom ? new Date(rawCreatedFrom) : undefined,
  )
  const [createdTo, setCreatedTo] = useState<Date | undefined>(
    rawCreatedTo ? new Date(rawCreatedTo) : undefined,
  )

  useEffect(() => {
    if (searchInput === '') {
      setDebouncedSearch('')
      return
    }
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput)
    }, 300)
    return () => clearTimeout(timer)
  }, [searchInput])

  const handleSearchChange = useCallback((value: string) => {
    setSearchInput(value)
    setRowSelection({})
    setPage(1)
  }, [])

  const handleStatusChange = useCallback((value: MembershipStatus | null) => {
    setStatus(value)
    setRowSelection({})
    setPage(1)
  }, [])

  const handleGenderChange = useCallback((value: Gender | null) => {
    setGender(value)
    setRowSelection({})
    setPage(1)
  }, [])

  const handleCreatedFromChange = useCallback((value: Date | undefined) => {
    setCreatedFrom(value)
    setRowSelection({})
    setPage(1)
  }, [])

  const handleCreatedToChange = useCallback((value: Date | undefined) => {
    setCreatedTo(value)
    setRowSelection({})
    setPage(1)
  }, [])

  const handleSizeChange = useCallback((newSize: number) => {
    setSize(newSize)
    setPage(1)
  }, [])

  const sortField = sorting[0]?.id ?? 'createdAt'
  const sortDirection: 'asc' | 'desc' = sorting[0]
    ? sorting[0].desc
      ? 'desc'
      : 'asc'
    : 'desc'

  const createdFromParam = useMemo(
    () => formatDateParam(createdFrom),
    [createdFrom],
  )
  const createdToParam = useMemo(() => formatDateParam(createdTo), [createdTo])

  const filterOptions: AllMembersQueryParams = useMemo(
    () => ({
      page,
      pageSize: size,
      sortField,
      sortDirection,
      status: status ?? undefined,
      search: debouncedSearch,
      gender: gender ?? undefined,
      createdFrom: createdFromParam,
      createdTo: createdToParam,
    }),
    [
      page,
      size,
      sortField,
      sortDirection,
      status,
      debouncedSearch,
      gender,
      createdFromParam,
      createdToParam,
    ],
  )

  const isFiltered = useMemo(() => {
    return Boolean(
      debouncedSearch.trim() ||
        status ||
        gender ||
        createdFromParam ||
        createdToParam,
    )
  }, [debouncedSearch, status, gender, createdFromParam, createdToParam])

  const selectedIds = useMemo(
    () => Object.keys(rowSelection).filter((id) => rowSelection[id]),
    [rowSelection],
  )

  useEffect(() => {
    let active = true
    const getMembers = async () => {
      setLoading(true)
      const { data: rows, meta: nextMeta } = await getAllMembers(filterOptions)
      if (!active) return
      const membersData: MemberTableColumns[] = rows.map((member) => ({
        id: member.id,
        name: member.name,
        membershipNumber: member.membership?.membershipNumber ?? null,
        legacyMembershipNumber:
          member.membership?.legacyMembershipNumber ?? null,
        email: member.email,
        phone: member.userInfo?.phoneNumber ?? 'N/A',
        status: member.membership?.status ?? MembershipStatus.PENDING,
        interests: member.membership?.interests ?? [],
        createdAt: member.createdAt,
        gender: member.userInfo?.gender ?? null,
      }))

      setMembers(membersData)
      setMeta(nextMeta)
      setLoading(false)
    }

    getMembers()
    return () => {
      active = false
    }
  }, [filterOptions])

  const handleDownloadCsv = useCallback(async () => {
    if (!canExportMembers || isDownloading) return
    setIsDownloading(true)
    try {
      const response = await fetch('/api/admin/members/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          search: debouncedSearch,
          status: status ?? undefined,
          gender: gender ?? undefined,
          createdFrom: createdFromParam,
          createdTo: createdToParam,
          sortField,
          sortDirection,
          ids: selectedIds.length > 0 ? selectedIds : undefined,
        }),
      })

      if (!response.ok) {
        const message = (await response.text()).trim()
        toast.error(message || 'Failed to download members CSV.')
        return
      }

      const truncated = response.headers.get('X-Export-Truncated') === 'true'
      const rawLimit = Number(response.headers.get('X-Export-Limit'))
      const limitLabel =
        Number.isFinite(rawLimit) && rawLimit > 0
          ? rawLimit.toLocaleString()
          : '50,000'

      const blob = await response.blob()
      const filename = parseFilenameFromDisposition(
        response.headers.get('Content-Disposition'),
        selectedIds.length > 0 ? 'members-selected.csv' : 'members.csv',
      )
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = filename
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)

      if (truncated) {
        toast.warning(
          `Export stopped at ${limitLabel} members. Narrow your filters and export in smaller batches to download the rest.`,
        )
      }
    } catch {
      toast.error('Failed to download members CSV.')
    } finally {
      setIsDownloading(false)
    }
  }, [
    canExportMembers,
    isDownloading,
    debouncedSearch,
    status,
    gender,
    createdFromParam,
    createdToParam,
    sortField,
    sortDirection,
    selectedIds,
  ])

  return (
    <div className='space-y-4'>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <div>
          <h1 className='text-2xl font-semibold tracking-tight'>
            {t('page.title')}
          </h1>
          <p className='text-sm text-muted-foreground'>
            {meta.total} {meta.total === 1 ? 'member' : 'members'}
            {isFiltered ? ' matching filters' : ''}
          </p>
        </div>

        {canCreateMembers && (
          <Button asChild className='rounded-sm'>
            <Link href='/admin/members/new'>
              <UserPlus className='h-4 w-4' />
              {t('buttons.add_member')}
            </Link>
          </Button>
        )}
      </div>

      <DataTable
        columns={columns}
        data={members}
        loading={loading}
        emptyText={t('table.body.empty')}
        sorting={sorting}
        onSortingChange={setSorting}
        getRowId={(row) => row.id}
        rowSelection={rowSelection}
        onRowSelectionChange={setRowSelection}
        renderMobileRow={({ original: member, isSelected, toggleSelected }) => (
          <div
            className='rounded-lg border bg-surface-container-lowest p-3.5 space-y-2.5'
            data-state={isSelected ? 'selected' : undefined}
          >
            <div className='flex items-start justify-between gap-2'>
              <div className='flex items-start gap-2.5 min-w-0'>
                <Checkbox
                  checked={isSelected}
                  onCheckedChange={(value) => toggleSelected(!!value)}
                  aria-label={`Select ${member.name}`}
                  className='mt-0.5'
                />
                <div className='min-w-0'>
                  <p className='font-semibold text-sm text-foreground truncate'>
                    {member.name}
                  </p>
                  <p className='text-xs text-muted-foreground truncate'>
                    {member.email}
                  </p>
                </div>
              </div>
              <div className='shrink-0'>
                <StatusChip status={member.status} />
              </div>
            </div>

            <div className='flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground pl-7'>
              <div className='min-w-0'>
                <MembershipNumber
                  number={member.membershipNumber}
                  legacyNumber={member.legacyMembershipNumber}
                  showLegacy
                  fallback='—'
                />
                <div className='mt-0.5'>
                  {member.phone !== 'N/A' ? `${member.phone} · ` : ''}
                  Joined {formatDate(member.createdAt)}
                </div>
              </div>
              <Button size='sm' className='h-8 rounded-sm text-on-primary shrink-0' asChild>
                <Link href={`/admin/members/${member.id}`}>
                  {t('buttons.view')}
                </Link>
              </Button>
            </div>
          </div>
        )}
        filterUI={
          <MembersFilterUI
            search={searchInput}
            setSearch={handleSearchChange}
            isFiltered={isFiltered}
            gender={gender}
            setGender={handleGenderChange}
            status={status}
            setStatus={handleStatusChange}
            createdFrom={createdFrom}
            createdTo={createdTo}
            setCreatedFrom={handleCreatedFromChange}
            setCreatedTo={handleCreatedToChange}
            selectedCount={selectedIds.length}
            canExportMembers={canExportMembers}
            isDownloading={isDownloading}
            onDownload={handleDownloadCsv}
          />
        }
      />

      {selectedIds.length > 0 && (
        <div className='flex flex-wrap items-center gap-3 text-sm text-muted-foreground'>
          <span>{selectedIds.length} member(s) selected</span>
          <Button
            type='button'
            variant='link'
            size='sm'
            className='h-auto p-0 text-xs'
            onClick={() => setRowSelection({})}
          >
            {t('buttons.clear_selection')}
          </Button>
        </div>
      )}

      <TablePagination
        page={page}
        totalPages={meta.totalPages}
        setPage={setPage}
        setSize={handleSizeChange}
        rowsPerPageOption={[10, 25, 50]}
      />
    </div>
  )
}

export default MembersData
