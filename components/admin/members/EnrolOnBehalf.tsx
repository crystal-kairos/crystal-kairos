'use client'

import { useMemo, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Handshake, Loader2, PiggyBank } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { formatCurrency } from '@/lib/formatter'
import { createSavingsForMemberAction } from '@/models/admin/savingsActions'
import { addMemberToEAjoGroupAction } from '@/models/admin/eajoActions'

export interface EnrolProduct {
  id: string
  title: string
  type: 'FIXED' | 'REGULAR' | 'STAGGERED'
  termRates: { durationMonths: number; ratePercent: number }[]
}

export interface EnrolGroup {
  id: string
  title: string
  totalSlots: number
  contributionAmount: number
  availableSlots: number
}

const selectClass = 'h-9 rounded-sm border border-outline-variant/40 bg-background px-2 text-sm'

/**
 * Owner decision OQ-23 / UF-05: staff may enrol an approved member on their behalf when the
 * corresponding owner switch (`allowStaffEnrolSavings` / `allowStaffEnrolEAjo`) is enabled.
 * Both go through the member's own rules: a savings plan waits for its first deposit; an e-ajo
 * application needs the guarantor's consent and an approval.
 */
export const EnrolOnBehalf = ({
  memberId,
  memberName,
  products,
  groups,
}: {
  memberId: string
  memberName: string
  /** null = staff member may not manage savings or society switch is off */
  products: EnrolProduct[] | null
  /** null = staff member may not manage e-ajo or society switch is off */
  groups: EnrolGroup[] | null
}) => {
  const [open, setOpen] = useState<'savings' | 'eajo' | null>(null)
  if (!products && !groups) return null
  return (
    <div className='flex flex-wrap gap-2 mt-4 mb-6'>
      {products ? (
        <Button variant='outline' size='sm' onClick={() => setOpen('savings')}>
          <PiggyBank className='w-4 h-4' /> Enrol in savings plan
        </Button>
      ) : null}
      {groups ? (
        <Button variant='outline' size='sm' onClick={() => setOpen('eajo')}>
          <Handshake className='w-4 h-4' /> Apply for e-ajo
        </Button>
      ) : null}
      {open === 'savings' && products ? (
        <SavingsDialog memberId={memberId} memberName={memberName} products={products} onClose={() => setOpen(null)} />
      ) : null}
      {open === 'eajo' && groups ? (
        <EAjoDialog memberId={memberId} memberName={memberName} groups={groups} onClose={() => setOpen(null)} />
      ) : null}
    </div>
  )
}

const SavingsDialog = ({
  memberId,
  memberName,
  products,
  onClose,
}: {
  memberId: string
  memberName: string
  products: EnrolProduct[]
  onClose: () => void
}) => {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [productId, setProductId] = useState(products[0]?.id ?? '')
  const product = useMemo(() => products.find((p) => p.id === productId), [products, productId])
  const [months, setMonths] = useState<number>(product?.termRates[0]?.durationMonths ?? 0)
  const [frequency, setFrequency] = useState<'MONTHLY' | 'WEEKLY' | 'DAILY'>('MONTHLY')
  const [amount, setAmount] = useState('')
  const [error, setError] = useState<string | null>(null)

  const submit = () => {
    setError(null)
    startTransition(async () => {
      const res = await createSavingsForMemberAction({
        userId: memberId,
        productId,
        durationMonths: months,
        targetAmount: product?.type === 'STAGGERED' ? null : amount,
        frequency: product?.type === 'REGULAR' ? frequency : null,
      })
      if (res.success) {
        toast.success(`${memberName} is subscribed. The plan starts when their first deposit is confirmed.`)
        onClose()
        router.refresh()
      } else setError(res.error ?? 'The member could not be subscribed.')
    })
  }

  return (
    <Dialog open onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent mobileSheet className='sm:max-w-md'>
        <DialogHeader>
          <DialogTitle>Enrol {memberName} in a savings plan</DialogTitle>
          <DialogDescription>
            The same as the member subscribing themselves: the rate is fixed now, and the plan waits for the member&apos;s
            first deposit receipt.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className='grid gap-3'>
            <div className='grid gap-1'>
              <Label htmlFor='eb-product' className='text-xs'>Plan</Label>
              <select
                id='eb-product'
                className={selectClass}
                value={productId}
                onChange={(e) => {
                  setProductId(e.target.value)
                  setMonths(products.find((p) => p.id === e.target.value)?.termRates[0]?.durationMonths ?? 0)
                }}
              >
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title} ({p.type.toLowerCase()})
                  </option>
                ))}
              </select>
            </div>
            <div className='grid gap-1'>
              <Label htmlFor='eb-term' className='text-xs'>Term</Label>
              <select id='eb-term' className={selectClass} value={months} onChange={(e) => setMonths(Number(e.target.value))}>
                {product?.termRates.map((t) => (
                  <option key={t.durationMonths} value={t.durationMonths}>
                    {t.durationMonths} month{t.durationMonths === 1 ? '' : 's'} · {t.ratePercent}%
                  </option>
                ))}
              </select>
            </div>
            {product?.type === 'REGULAR' ? (
              <div className='grid gap-1'>
                <Label htmlFor='eb-frequency' className='text-xs'>How often</Label>
                <select id='eb-frequency' className={selectClass} value={frequency} onChange={(e) => setFrequency(e.target.value as typeof frequency)}>
                  <option value='MONTHLY'>Monthly</option>
                  <option value='WEEKLY'>Weekly</option>
                  <option value='DAILY'>Daily</option>
                </select>
              </div>
            ) : null}
            {product && product.type !== 'STAGGERED' ? (
              <div className='grid gap-1'>
                <Label htmlFor='eb-amount' className='text-xs'>
                  {product.type === 'FIXED' ? 'Target amount (₦)' : 'Amount per deposit (₦)'}
                </Label>
                <Input id='eb-amount' inputMode='decimal' value={amount} onChange={(e) => setAmount(e.target.value)} />
              </div>
            ) : null}
            {error ? <p role='alert' className='text-xs text-error'>{error}</p> : null}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button type='button' variant='outline' onClick={onClose} disabled={isPending}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={isPending || !productId || !months}>
            {isPending ? <Loader2 className='w-4 h-4 animate-spin' /> : null} Subscribe {memberName}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

const EAjoDialog = ({
  memberId,
  memberName,
  groups,
  onClose,
}: {
  memberId: string
  memberName: string
  groups: EnrolGroup[]
  onClose: () => void
}) => {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [groupId, setGroupId] = useState(groups[0]?.id ?? '')
  const group = groups.find((g) => g.id === groupId)
  const [slot, setSlot] = useState('1')
  const [guarantorEmail, setGuarantorEmail] = useState('')
  const [error, setError] = useState<string | null>(null)

  const submit = () => {
    setError(null)
    startTransition(async () => {
      const res = await addMemberToEAjoGroupAction({
        userId: memberId,
        groupId,
        payoutPosition: Number(slot),
        guarantorEmail: guarantorEmail.trim(),
      })
      if (res.success) {
        toast.success(`Application filed for ${memberName}. It waits for the guarantor's consent and an approval.`)
        onClose()
        router.refresh()
      } else setError(res.error ?? 'The application could not be filed.')
    })
  }

  return (
    <Dialog open onOpenChange={(o) => (!o ? onClose() : undefined)}>
      <DialogContent mobileSheet className='sm:max-w-md'>
        <DialogHeader>
          <DialogTitle>Apply for e-ajo for {memberName}</DialogTitle>
          <DialogDescription>
            The same as the member applying themselves: the guarantor must accept, and the application is approved on the
            group page.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          {groups.length === 0 ? (
            <p className='text-sm text-muted-foreground'>No e-ajo group is open for applications.</p>
          ) : (
            <div className='grid gap-3'>
              <div className='grid gap-1'>
                <Label htmlFor='ej-group' className='text-xs'>Group</Label>
                <select id='ej-group' className={selectClass} value={groupId} onChange={(e) => setGroupId(e.target.value)}>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.title} · {formatCurrency(g.contributionAmount)}/month · {g.availableSlots} of {g.totalSlots} slots open
                    </option>
                  ))}
                </select>
              </div>
              <div className='grid gap-1'>
                <Label htmlFor='ej-slot' className='text-xs'>Payout slot (1–{group?.totalSlots ?? 12})</Label>
                <Input id='ej-slot' type='number' min={1} max={group?.totalSlots ?? 12} value={slot} onChange={(e) => setSlot(e.target.value)} />
              </div>
              <div className='grid gap-1'>
                <Label htmlFor='ej-guarantor' className='text-xs'>Guarantor&apos;s email (another member)</Label>
                <Input id='ej-guarantor' type='email' autoComplete='off' value={guarantorEmail} onChange={(e) => setGuarantorEmail(e.target.value)} />
              </div>
              {error ? <p role='alert' className='text-xs text-error'>{error}</p> : null}
            </div>
          )}
        </DialogBody>
        <DialogFooter>
          <Button type='button' variant='outline' onClick={onClose} disabled={isPending}>
            Cancel
          </Button>
          {groups.length > 0 && (
            <Button onClick={submit} disabled={isPending || !groupId || !guarantorEmail.trim()}>
              {isPending ? <Loader2 className='w-4 h-4 animate-spin' /> : null} File application
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
