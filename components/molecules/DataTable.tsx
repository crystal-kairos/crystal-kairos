'use client'

import {
  ColumnDef,
  flexRender,
  getCoreRowModel,
  getSortedRowModel,
  OnChangeFn,
  RowSelectionState,
  SortingState,
  useReactTable,
  VisibilityState,
} from '@tanstack/react-table'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../ui/table'
import { cn } from '@/lib/utils'
import { ReactNode, useEffect, useState } from 'react'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu'
import { Button } from '../ui/button'
import { Skeleton } from '../ui/skeleton'
import { ChevronUp } from 'lucide-react'
import { useTranslation } from 'react-i18next'

interface TableProps<TData, TValues> {
  columns: ColumnDef<TData, TValues>[]
  data: TData[]
  loading: boolean
  emptyText: string
  sorting: SortingState
  onSortingChange: OnChangeFn<SortingState>
  filterUI?: ReactNode
  onSelectedRowsChange?: (rows: TData[]) => void
  getRowId?: (originalRow: TData, index: number) => string
  rowSelection?: RowSelectionState
  onRowSelectionChange?: OnChangeFn<RowSelectionState>
  /** UF-14: optional stacked card renderer shown below `md` instead of the wide table. */
  renderMobileRow?: (row: {
    original: TData
    id: string
    isSelected: boolean
    toggleSelected: (value?: boolean) => void
  }) => ReactNode
}

const DataTable = <TData, TValues>({
  columns,
  data,
  loading,
  emptyText,
  sorting,
  filterUI,
  onSortingChange,
  onSelectedRowsChange,
  getRowId,
  rowSelection: controlledRowSelection,
  onRowSelectionChange: controlledOnRowSelectionChange,
  renderMobileRow,
}: TableProps<TData, TValues>) => {
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({})
  const [internalRowSelection, setInternalRowSelection] =
    useState<RowSelectionState>({})
  const rowSelection = controlledRowSelection ?? internalRowSelection
  const setRowSelection =
    controlledOnRowSelectionChange ?? setInternalRowSelection
  const { t } = useTranslation('common')

  const table = useReactTable({
    data,
    columns,
    getRowId,
    getCoreRowModel: getCoreRowModel(),
    onSortingChange,
    getSortedRowModel: getSortedRowModel(),
    onColumnVisibilityChange: setColumnVisibility,
    onRowSelectionChange: setRowSelection,
    manualSorting: true,
    state: { sorting, columnVisibility, rowSelection },
  })

  useEffect(() => {
    if (!onSelectedRowsChange) return
    const selectedRows = table
      .getSelectedRowModel()
      .rows.map((row) => row.original)
    onSelectedRowsChange(selectedRows)
  }, [rowSelection, data, onSelectedRowsChange, table])

  const rows = table.getRowModel().rows

  return (
    <div>
      <div className='flex flex-wrap items-center mb-4 gap-2'>
        {filterUI}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              className={cn(
                'ml-auto rounded-sm cursor-pointer text-on-primary text-xs',
                renderMobileRow ? 'hidden md:inline-flex' : undefined,
              )}
            >
              {t('table.filters.column')} <ChevronUp />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align='end' className='rounded-md'>
            {(() => {
              const hideAbleColumns = table
                .getAllColumns()
                .filter((column) => column.getCanHide())
              const areAllHideAbleColumnsVisible = hideAbleColumns.every(
                (column) => column.getIsVisible(),
              )

              return (
                <>
                  {hideAbleColumns.map((column) => {
                    return (
                      <DropdownMenuCheckboxItem
                        key={column.id}
                        checked={column.getIsVisible()}
                        onCheckedChange={(value) =>
                          column.toggleVisibility(!!value)
                        }
                        className='capitalize cursor-pointer hover:bg-surface-container-low rounded-sm'
                      >
                        {column.id}
                      </DropdownMenuCheckboxItem>
                    )
                  })}
                  {hideAbleColumns.length > 0 && (
                    <div className='my-1 h-px bg-outline-variant' />
                  )}
                  <DropdownMenuCheckboxItem
                    checked={areAllHideAbleColumnsVisible}
                    onCheckedChange={(value) => {
                      const shouldShowAll = !!value
                      hideAbleColumns.forEach((column) => {
                        column.toggleVisibility(shouldShowAll)
                      })
                    }}
                    className='capitalize cursor-pointer hover:bg-surface-container-low rounded-sm font-medium'
                  >
                    {areAllHideAbleColumnsVisible
                      ? t('table.filters.hide_all_columns')
                      : t('table.filters.show_all_columns')}
                  </DropdownMenuCheckboxItem>
                </>
              )
            })()}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {renderMobileRow ? (
        <div
          className={cn(
            'md:hidden space-y-2.5',
            loading ? 'opacity-60' : 'opacity-100',
          )}
          aria-busy={loading}
        >
          {loading && !rows.length ? (
            Array.from({ length: 4 }).map((_, i) => (
              <div
                key={`mobile-loading-${i}`}
                aria-hidden='true'
                className='rounded-lg border bg-surface-container-lowest p-3.5 space-y-2'
              >
                <Skeleton className='h-4 w-40 rounded-sm bg-muted-foreground/15' />
                <Skeleton className='h-3 w-56 rounded-sm bg-muted-foreground/15' />
                <Skeleton className='h-3 w-28 rounded-sm bg-muted-foreground/15' />
              </div>
            ))
          ) : rows.length ? (
            rows.map((row) => (
              <div key={row.id}>
                {renderMobileRow({
                  original: row.original,
                  id: row.id,
                  isSelected: row.getIsSelected(),
                  toggleSelected: (value) => row.toggleSelected(value),
                })}
              </div>
            ))
          ) : (
            <div className='rounded-lg border border-dashed py-10 px-4 text-center text-sm text-muted-foreground'>
              {emptyText}
            </div>
          )}
        </div>
      ) : null}

      <div
        className={cn(
          'overflow-hidden rounded-md border',
          renderMobileRow ? 'hidden md:block' : undefined,
        )}
      >
        <Table>
          <TableHeader>
            {table.getHeaderGroups().map((headerGroup) => {
              return (
                <TableRow key={headerGroup.id}>
                  {headerGroup.headers.map((header) => {
                    return (
                      <TableHead key={header.id}>
                        {header.isPlaceholder
                          ? null
                          : flexRender(
                              header.column.columnDef.header,
                              header.getContext(),
                            )}
                      </TableHead>
                    )
                  })}
                </TableRow>
              )
            })}
          </TableHeader>

          <TableBody
            className={cn(loading ? 'opacity-50' : 'opacity-100')}
            aria-busy={loading}
          >
            {loading && !rows.length ? (
              Array.from({ length: 5 }).map((_, i) => (
                <TableRow key={`loading-${i}`} aria-hidden='true'>
                  {columns.map((_, j) => (
                    <TableCell key={j}>
                      <Skeleton className='h-4 w-full max-w-40 rounded-sm bg-muted-foreground/15' />
                    </TableCell>
                  ))}
                </TableRow>
              ))
            ) : rows.length ? (
              rows.map((row) => {
                return (
                  <TableRow
                    key={row.id}
                    data-state={row.getIsSelected() && 'selected'}
                  >
                    {row.getVisibleCells().map((cell) => {
                      return (
                        <TableCell key={cell.id}>
                          {flexRender(
                            cell.column.columnDef.cell,
                            cell.getContext(),
                          )}
                        </TableCell>
                      )
                    })}
                  </TableRow>
                )
              })
            ) : (
              <TableRow>
                <TableCell
                  colSpan={columns.length}
                  className='h-24 text-center'
                >
                  {emptyText}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}

export default DataTable
