'use client'

import { useState } from 'react'
import { AlertTriangle, CalendarClock, Send } from 'lucide-react'
import {
  NotificationAudienceType,
  NotificationCampaignCategory,
  NotificationChannel,
} from '@/generated/prisma/enums'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { audienceLabel } from '@/features/notification/campaigns/rules'

export interface SendConfirmationDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  mode: 'send_now' | 'schedule'
  audienceType: NotificationAudienceType
  recipientCount: number
  channels: NotificationChannel[]
  category: NotificationCampaignCategory
  title: string
  scheduledForDisplay?: string | null
  requiresExplicitPhrase: boolean
  busy: boolean
  onConfirm: () => void
}

/**
 * Explicit send/schedule confirmation dialog (P4-05).
 * For large or all-member sends, requires typing `SEND <count>` (or `SCHEDULE <count>`) to prevent
 * accidental broadcasts to the entire cooperative.
 */
export function SendConfirmationDialog({
  open,
  onOpenChange,
  mode,
  audienceType,
  recipientCount,
  channels,
  category,
  title,
  scheduledForDisplay,
  requiresExplicitPhrase,
  busy,
  onConfirm,
}: SendConfirmationDialogProps) {
  const [typed, setTyped] = useState('')
  const expectedPhrase = `${mode === 'send_now' ? 'SEND' : 'SCHEDULE'} ${recipientCount}`
  const phraseMatches = !requiresExplicitPhrase || typed.trim().toUpperCase() === expectedPhrase

  const handleOpenChange = (next: boolean) => {
    if (!next) setTyped('')
    if (!busy) onOpenChange(next)
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent mobileSheet>
        <DialogHeader>
          <DialogTitle className='flex items-center gap-2'>
            {requiresExplicitPhrase ? (
              <AlertTriangle className='w-5 h-5 text-amber-500' />
            ) : mode === 'send_now' ? (
              <Send className='w-5 h-5 text-primary' />
            ) : (
              <CalendarClock className='w-5 h-5 text-primary' />
            )}
            {mode === 'send_now' ? 'Confirm immediate send' : 'Confirm scheduled campaign'}
          </DialogTitle>
          <DialogDescription>
            {mode === 'send_now'
              ? 'This will immediately create individual notification records for each matched member and cannot be undone.'
              : 'This will queue the campaign for automatic dispatch at the scheduled time. You can cancel it any time before dispatch.'}
          </DialogDescription>
        </DialogHeader>

        <DialogBody className='space-y-4'>
          <div className='rounded-lg border bg-muted/30 p-3 space-y-1.5 text-sm'>
            <div className='flex justify-between gap-2'>
              <span className='text-muted-foreground'>Audience</span>
              <span className='font-medium text-right'>{audienceLabel(audienceType)}</span>
            </div>
            <div className='flex justify-between gap-2'>
              <span className='text-muted-foreground'>Matched members</span>
              <span className='font-semibold text-right'>
                {recipientCount} active member{recipientCount === 1 ? '' : 's'}
              </span>
            </div>
            <div className='flex justify-between gap-2'>
              <span className='text-muted-foreground'>Channels</span>
              <span className='font-medium text-right'>
                {channels.map((c) => (c === NotificationChannel.IN_APP ? 'In-app' : 'Email')).join(' + ')}
              </span>
            </div>
            <div className='flex justify-between gap-2'>
              <span className='text-muted-foreground'>Category</span>
              <span className='font-medium text-right'>
                {category === NotificationCampaignCategory.ESSENTIAL ? 'Essential notice' : 'Announcement'}
              </span>
            </div>
            <div className='flex justify-between gap-2'>
              <span className='text-muted-foreground'>Headline</span>
              <span className='font-medium text-right truncate max-w-[240px]'>{title}</span>
            </div>
            {mode === 'schedule' && scheduledForDisplay && (
              <div className='flex justify-between gap-2'>
                <span className='text-muted-foreground'>Scheduled for</span>
                <span className='font-medium text-right'>{scheduledForDisplay}</span>
              </div>
            )}
          </div>

          {requiresExplicitPhrase && (
            <div className='space-y-1.5'>
              <Label htmlFor='confirm-send-phrase' className='text-xs'>
                Type <code className='rounded bg-muted px-1.5 py-0.5 font-semibold'>{expectedPhrase}</code> to
                confirm this broadcast:
              </Label>
              <Input
                id='confirm-send-phrase'
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                placeholder={expectedPhrase}
                disabled={busy}
                autoComplete='off'
              />
            </div>
          )}
        </DialogBody>

        <DialogFooter>
          <Button type='button' variant='outline' onClick={() => handleOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button
            type='button'
            disabled={busy || !phraseMatches}
            onClick={() => {
              onConfirm()
            }}
          >
            {busy
              ? mode === 'send_now'
                ? 'Sending…'
                : 'Scheduling…'
              : mode === 'send_now'
                ? `Send to ${recipientCount} member${recipientCount === 1 ? '' : 's'}`
                : 'Schedule campaign'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
