'use client'

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { LinkPager } from '@/components/molecules/LinkPager'
import { SavingsStatusBadge } from '@/components/savings/SavingsStatusBadge'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { HorizontalScrollStrip } from '@/components/ui/HorizontalScrollStrip'
import { RateSummary } from '@/components/savings/RateSummary'
import type { SavingsRateSummary } from '@/lib/domain/rate-policy'
import { useState, useTransition } from 'react'
import {
  MoreHorizontal,
  Plus,
  Search,
  Power,
  PowerOff,
  Pencil,
  Eye,
  PiggyBank,
} from 'lucide-react'
import Link from 'next/link'
import { toggleSavingsProductStatusAction } from '@/models/admin/savingsActions'
import { toast } from 'sonner'
import { useRouter } from 'next/navigation'
import * as LucideIcons from 'lucide-react'

interface SavingsProduct {
  id: string
  type: string
  title: string
  description: string
  badge: string | null
  icon: string
  isActive: boolean
  /** UF-08: built on the server from the product's active term rates. */
  rateSummary: SavingsRateSummary
}

interface UserSavings {
  id: string
  savingsType: string
  status: string
  targetAmount: number | null
  currentBalance: number
  totalDeposited: number
  ratePercentSnapshot: number
  durationMonths: number
  createdAt: Date
  user: { name: string; email: string; username: string }
}

interface AdminSavingsClientProps {
  products: SavingsProduct[]
  /** One page of members' plans, filtered on the server (P5-03). */
  userSavings: UserSavings[]
  meta: { total: number; page: number; pageSize: number; totalPages: number }
  statusFilter: string
  search: string
  loadError?: string | null
}

const PLAN_STATUS_FILTERS = ['ALL', 'PENDING', 'ACTIVE', 'MATURED', 'WITHDRAWAL_PENDING', 'WITHDRAWN', 'CANCELLED'] as const

function savingsHref(status: string, search: string, page = 1) {
  const params = new URLSearchParams()
  if (status !== 'ALL') params.set('status', status)
  if (search) params.set('q', search)
  if (page > 1) params.set('page', String(page))
  const qs = params.toString()
  return qs ? `/admin/savings?${qs}` : '/admin/savings'
}

const getIcon = (name: string) => {
  const IconComponent = (LucideIcons as unknown as Record<string, React.ComponentType<{ className?: string }> | undefined>)[name]
  return IconComponent ? (
    <IconComponent className='w-4 h-4' />
  ) : (
    <PiggyBank className='w-4 h-4' />
  )
}

export const AdminSavingsClient = ({
  products,
  userSavings,
  meta,
  statusFilter,
  search,
  loadError,
}: AdminSavingsClientProps) => {
  const router = useRouter()
  const filteredUserSavings = userSavings

  // UF-08: deactivation is confirmed first; activation is harmless and runs at once.
  const [confirmDeactivate, setConfirmDeactivate] = useState<SavingsProduct | null>(null)
  const [isToggling, startToggle] = useTransition()

  const handleToggleProduct = (product: SavingsProduct, isActive: boolean) => {
    startToggle(async () => {
      const res = await toggleSavingsProductStatusAction(product.id, isActive)
      if (res.success) {
        toast.success(`${product.title} is now ${isActive ? 'active' : 'inactive'}`)
        setConfirmDeactivate(null)
        router.refresh()
      } else {
        toast.error(res.error ?? 'Could not update the product')
      }
    })
  }

  const formatCurrency = (val: number) => {
    return new Intl.NumberFormat('en-NG', {
      style: 'currency',
      currency: 'NGN',
      minimumFractionDigits: 0,
    }).format(val)
  }

  return (
    <div className='flex flex-col gap-6 w-full max-w-7xl mx-auto'>
      <header className='flex flex-col md:flex-row md:items-center justify-between gap-4'>
        <div>
          <h2 className='text-2xl font-bold font-heading text-primary leading-tight'>
            Savings Management
          </h2>
          <p className='text-muted-foreground text-sm mt-1'>
            Manage available savings products and oversee all user savings
            accounts.
          </p>
        </div>
      </header>

      <Tabs defaultValue='user-savings' className='w-full'>
        <TabsList className='grid w-full md:w-100 grid-cols-2 bg-surface-container'>
          <TabsTrigger value='user-savings'>Member savings</TabsTrigger>
          <TabsTrigger value='products'>Savings products</TabsTrigger>
        </TabsList>

        <TabsContent value='user-savings' className='mt-6'>
          <Card className='border border-outline-variant/30 shadow-none p-4 rounded-xl'>
            <div className='flex flex-col lg:flex-row lg:items-center justify-between gap-3 mb-4'>
              <HorizontalScrollStrip
                activeKey={statusFilter}
                as='nav'
                aria-label='Filter savings plans by status'
                className='lg:flex-1'
                contentClassName='gap-1'
              >
                {PLAN_STATUS_FILTERS.map((status) => (
                  <Link
                    key={status}
                    href={savingsHref(status, search)}
                    aria-current={statusFilter === status ? 'page' : undefined}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold shrink-0 ${
                      statusFilter === status ? 'bg-primary text-on-primary' : 'text-muted-foreground hover:bg-outline-variant/20'
                    }`}
                  >
                    {status === 'ALL' ? 'All' : status.replace('_', ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase())}
                  </Link>
                ))}
              </HorizontalScrollStrip>
              <form
                action='/admin/savings'
                method='get'
                role='search'
                className='flex items-center gap-2 bg-surface-container/50 px-3 py-2 rounded-lg lg:max-w-sm w-full border border-outline-variant/30 focus-within:ring-2 focus-within:ring-primary/20 transition-all shrink-0'
              >
                {statusFilter !== 'ALL' ? <input type='hidden' name='status' value={statusFilter} /> : null}
                <Search className='w-4 h-4 text-muted-foreground shrink-0' />
                <Input
                  name='q'
                  aria-label='Search savings plans by member name, email or username, or by plan type, then press Enter'
                  title='Search savings plans by member name, email or username, or by plan type, then press Enter'
                  placeholder='Search member or plan…'
                  defaultValue={search}
                  maxLength={100}
                  className='border-0 bg-transparent shadow-none h-8 p-0 focus-visible:ring-0 placeholder:text-muted-foreground text-sm'
                />
              </form>
            </div>
            {loadError ? (
              <p role='alert' className='text-sm text-error mb-3'>
                {loadError}
              </p>
            ) : null}

            {/* Mobile stacked cards */}
            <div className='md:hidden space-y-2.5'>
              {filteredUserSavings.length === 0 ? (
                <div className='rounded-md border border-dashed py-8 px-4 text-center text-sm text-muted-foreground'>
                  No user savings found.
                </div>
              ) : (
                filteredUserSavings.map((savings) => (
                  <div
                    key={savings.id}
                    className='rounded-lg border border-outline-variant/25 bg-surface-container-lowest p-3.5 space-y-2 text-xs'
                  >
                    <div className='flex items-start justify-between gap-2'>
                      <div className='min-w-0'>
                        <p className='font-bold text-primary text-sm truncate'>{savings.user.name}</p>
                        <p className='text-muted-foreground truncate'>{savings.user.email}</p>
                      </div>
                      <div className='shrink-0'>
                        <SavingsStatusBadge kind='plan' status={savings.status} />
                      </div>
                    </div>
                    <div className='flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-outline-variant/15'>
                      <div className='flex flex-wrap items-center gap-2'>
                        <span className='px-2 py-0.5 rounded bg-primary/10 text-primary text-[10px] font-bold uppercase tracking-wider'>
                          {savings.savingsType}
                        </span>
                        <span className='font-mono font-semibold text-sm text-foreground'>
                          {formatCurrency(savings.currentBalance)}
                        </span>
                        <span className='font-mono text-success'>
                          {savings.ratePercentSnapshot}% / {savings.durationMonths} mo
                        </span>
                      </div>
                      <Button variant='outline' size='sm' className='h-8 text-xs shrink-0' asChild>
                        <Link href={`/admin/savings/accounts/${savings.id}`}>
                          <Eye className='w-3.5 h-3.5 mr-1' /> View
                        </Link>
                      </Button>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className='hidden md:block rounded-md border border-outline-variant/30 overflow-hidden'>
              <Table>
                <TableHeader className='bg-surface-container/30'>
                  <TableRow className='hover:bg-transparent'>
                    <TableHead className='font-semibold'>Member</TableHead>
                    <TableHead className='font-semibold'>Type</TableHead>
                    <TableHead className='font-semibold'>Balance</TableHead>
                    <TableHead className='font-semibold'>Rate / term</TableHead>
                    <TableHead className='font-semibold'>Status</TableHead>
                    <TableHead className='font-semibold text-right'>
                      Actions
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredUserSavings.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={6}
                        className='text-center py-8 text-muted-foreground'
                      >
                        No user savings found.
                      </TableCell>
                    </TableRow>
                  ) : (
                    filteredUserSavings.map((savings) => (
                      <TableRow
                        key={savings.id}
                        className='hover:bg-surface-container-low transition-colors'
                      >
                        <TableCell>
                          <div className='flex flex-col'>
                            <span className='font-bold text-primary text-sm'>
                              {savings.user.name}
                            </span>
                            <span className='text-xs text-muted-foreground'>
                              {savings.user.email}
                            </span>
                          </div>
                        </TableCell>
                        <TableCell>
                          <span className='px-2 py-0.5 rounded bg-primary/10 text-primary text-[10px] font-bold uppercase tracking-wider'>
                            {savings.savingsType}
                          </span>
                        </TableCell>
                        <TableCell className='font-mono font-semibold'>
                          {formatCurrency(savings.currentBalance)}
                        </TableCell>
                        <TableCell className='font-mono text-success'>
                          {savings.ratePercentSnapshot}% / {savings.durationMonths} mo
                        </TableCell>
                        <TableCell>
                          <SavingsStatusBadge kind='plan' status={savings.status} />
                        </TableCell>
                        <TableCell className='text-right'>
                          <Button
                            variant='ghost'
                            size='sm'
                            className='text-muted-foreground hover:text-primary'
                            asChild
                          >
                            <Link href={`/admin/savings/accounts/${savings.id}`}>
                              <Eye className='w-4 h-4' />
                            </Link>
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
            <div className='mt-4'>
              <LinkPager
                page={meta.page}
                totalPages={meta.totalPages}
                total={meta.total}
                noun='plan(s)'
                hrefFor={(p) => savingsHref(statusFilter, search, p)}
              />
            </div>
          </Card>
        </TabsContent>

        <TabsContent value='products' className='mt-6'>
          <Card className='border border-outline-variant/30 shadow-none p-4 rounded-xl'>
            <div className='flex justify-between items-center mb-4'>
              <h3 className='font-bold text-primary'>Configured Products</h3>
              <Button asChild size='sm' className='h-9'>
                <Link href='/admin/savings/new'>
                  <Plus className='w-4 h-4 mr-1.5' /> New product
                </Link>
              </Button>
            </div>

            <div className='grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4'>
              {products.length === 0 ? (
                <div className='col-span-full py-12 text-center text-muted-foreground border border-dashed rounded-lg bg-surface-container/30'>
                  No savings products configured yet.
                </div>
              ) : (
                products.map((product) => (
                  <Card
                    key={product.id}
                    className='bg-surface-container-lowest rounded-xl shadow-sm border border-outline-variant/20 p-5 flex flex-col gap-4 hover:shadow-md transition-all'
                  >
                    <div className='flex justify-between items-start gap-3'>
                      <div className='w-10 h-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0'>
                        {getIcon(product.icon)}
                      </div>
                      <div className='flex items-center gap-1'>
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${product.isActive ? 'bg-success/10 text-success' : 'bg-outline-variant/20 text-muted-foreground'}`}
                        >
                          {product.isActive ? 'Active' : 'Inactive'}
                        </span>
                        <DropdownMenu modal={false}>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant='ghost'
                              size='icon'
                              className='h-9 w-9 text-muted-foreground hover:text-primary'
                              aria-label={`Actions for ${product.title}`}
                            >
                              <MoreHorizontal className='w-4 h-4' />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align='end' className='w-48 min-w-48 rounded-xl p-1'>
                            <DropdownMenuItem asChild className='px-3 py-2'>
                              <Link href={`/admin/savings/${product.id}/edit`}>
                                <Pencil /> Edit
                              </Link>
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            {product.isActive ? (
                              <DropdownMenuItem
                                variant='destructive'
                                className='px-3 py-2'
                                disabled={isToggling}
                                onSelect={() => setConfirmDeactivate(product)}
                              >
                                <PowerOff /> Deactivate…
                              </DropdownMenuItem>
                            ) : (
                              <DropdownMenuItem
                                className='px-3 py-2 text-success'
                                disabled={isToggling}
                                onSelect={() => handleToggleProduct(product, true)}
                              >
                                <Power className='text-success' /> Activate
                              </DropdownMenuItem>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>

                    <div>
                      <div className='flex flex-wrap items-center gap-2'>
                        <h4 className='font-bold text-primary text-lg leading-snug'>
                          {product.title}
                        </h4>
                        <span className='px-2 py-0.5 rounded bg-primary/10 text-primary text-[10px] font-bold uppercase tracking-wider'>
                          {product.type}
                        </span>
                      </div>
                      <p className='text-muted-foreground text-xs mt-1 leading-relaxed line-clamp-3'>
                        {product.description}
                      </p>
                    </div>

                    <div className='mt-auto bg-surface-container/50 p-3 rounded-lg border border-outline-variant/20'>
                      <RateSummary
                        summary={product.rateSummary}
                        productTitle={product.title}
                        audience='staff'
                      />
                    </div>
                  </Card>
                ))
              )}
            </div>
          </Card>
        </TabsContent>
      </Tabs>

      <Dialog
        open={confirmDeactivate !== null}
        onOpenChange={(open) => {
          if (!open && !isToggling) setConfirmDeactivate(null)
        }}
      >
        <DialogContent mobileSheet className='sm:max-w-md' showCloseButton={!isToggling}>
          <DialogHeader>
            <DialogTitle className='text-primary'>
              Deactivate {confirmDeactivate?.title}?
            </DialogTitle>
          </DialogHeader>
          <DialogBody>
            <DialogDescription>
              Members will no longer be able to subscribe to this product. Existing plans are not
              affected: they keep their rate and term, and deposits and withdrawals continue as
              normal. You can activate the product again at any time.
            </DialogDescription>
          </DialogBody>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant='outline' disabled={isToggling}>
                Keep active
              </Button>
            </DialogClose>
            <Button
              variant='destructive'
              disabled={isToggling}
              onClick={() => confirmDeactivate && handleToggleProduct(confirmDeactivate, false)}
            >
              {isToggling ? 'Deactivating…' : 'Deactivate product'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
