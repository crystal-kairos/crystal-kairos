'use client'

import { useMemo, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Lock, Mail, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { ScrollableTable } from '@/components/ui/ScrollableTable'
import type { NotificationEventType } from '@/generated/prisma/enums'
import { assignTemplateAction, createTemplateAction, type TemplatesOverview } from '@/models/notifications/templates'
import { eventDisplayName, scopeDisplayName } from '@/features/notification/templates/variables'
import { SYSTEM_TEMPLATES } from '@/features/notification/templates/system/defaults'

const SELECT = 'h-9 rounded-md border border-input bg-background px-2 text-sm'

/** Email templates (P4-03): list, per-event assignment and "new template". NOTIFICATIONS_MANAGE. */
export function EmailTemplatesClient({
  overview,
  assignableEvents,
}: {
  overview: TemplatesOverview
  assignableEvents: NotificationEventType[]
}) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  const [eventType, setEventType] = useState<string>('')

  const assigned = useMemo(
    () => new Map(overview.assignments.map((a) => [a.eventType, a.templateId])),
    [overview.assignments],
  )
  const standard = overview.templates.find((t) => t.systemKey === 'standard')

  const choicesFor = (event: NotificationEventType) =>
    overview.templates.filter(
      (t) => t.scope.kind === 'general' || (t.scope.kind === 'event' && t.scope.event === event),
    )

  const assign = (event: NotificationEventType, templateId: string) => {
    startTransition(async () => {
      const res = await assignTemplateAction({ eventType: event, templateId: templateId || null })
      if (!res.success) return void toast.error(res.error ?? 'Could not change the template.')
      toast.success(`${eventDisplayName(event)} now uses ${templateId ? 'the chosen template' : 'the standard template'}.`)
      router.refresh()
    })
  }

  const create = () => {
    startTransition(async () => {
      const res = await createTemplateAction({
        name,
        eventType: (eventType || null) as NotificationEventType | null,
        content: SYSTEM_TEMPLATES.standard.content,
      })
      if (!res.success) return void toast.error(res.error ?? 'Could not create the template.')
      toast.success('Template created. Edit it, then choose it for an event.')
      router.push(`/admin/notifications/templates/${res.data.id}`)
    })
  }

  return (
    <div className='space-y-6'>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div>
          <h1 className='text-xl font-semibold'>Email templates</h1>
          <p className='text-sm text-muted-foreground max-w-2xl'>
            Emails are built from blocks with <code>{'{{variables}}'}</code>. Each save is a new revision; emails
            already sent keep the content they were sent with. System templates can be edited but not deleted.
          </p>
        </div>
        <Button onClick={() => setCreating(true)} disabled={isPending}>
          <Plus className='w-4 h-4 mr-1' /> New template
        </Button>
      </div>

      {/* Stacked mobile template cards */}
      <div className='space-y-3 md:hidden'>
        {overview.templates.map((t) => (
          <Card key={t.id} className='p-3.5 space-y-2 text-xs'>
            <div className='flex items-start justify-between gap-2'>
              <div className='min-w-0'>
                <Link href={`/admin/notifications/templates/${t.id}`} className='font-medium text-sm text-primary hover:underline'>
                  {t.name}
                </Link>
                {t.isSystem && (
                  <span className='ml-2 inline-flex items-center gap-1 rounded bg-slate-500/15 px-1.5 py-0.5 text-[10px] uppercase'>
                    <Lock className='w-3 h-3' /> System
                  </span>
                )}
              </div>
              <span className='text-muted-foreground shrink-0'>v{t.currentVersion}</span>
            </div>
            {t.description && <p className='text-muted-foreground'>{t.description}</p>}
            <div className='space-y-1 pt-2 border-t border-border/60'>
              <div>
                <span className='text-muted-foreground'>For: </span>
                <span>{scopeDisplayName(t.scope)}</span>
              </div>
              <div>
                <span className='text-muted-foreground'>Subject: </span>
                <span className='font-medium text-foreground'>{t.subject}</span>
              </div>
              <div>
                <span className='text-muted-foreground'>Used by: </span>
                <span>
                  {t.systemKey === 'standard'
                    ? 'Every event without its own template'
                    : t.systemKey === 'policy-update'
                      ? 'Default for Policy update'
                      : t.scope.kind === 'account'
                        ? 'Sent directly'
                        : t.assignedEvents.length
                          ? t.assignedEvents.map(eventDisplayName).join(', ')
                          : '—'}
                </span>
              </div>
            </div>
          </Card>
        ))}
      </div>

      <Card className='hidden md:block'>
        <CardContent className='p-0'>
          <ScrollableTable>
            <table className='w-full text-sm'>
              <thead className='text-left text-xs text-muted-foreground border-b'>
                <tr>
                  <th className='p-3'>Template</th>
                  <th className='p-3'>For</th>
                  <th className='p-3'>Subject</th>
                  <th className='p-3'>Revision</th>
                  <th className='p-3'>Used by</th>
                </tr>
              </thead>
              <tbody>
                {overview.templates.map((t) => (
                  <tr key={t.id} className='border-b last:border-0'>
                    <td className='p-3'>
                      <Link href={`/admin/notifications/templates/${t.id}`} className='font-medium text-primary hover:underline'>
                        {t.name}
                      </Link>
                      {t.isSystem && (
                        <span className='ml-2 inline-flex items-center gap-1 rounded bg-slate-500/15 px-1.5 py-0.5 text-[10px] uppercase'>
                          <Lock className='w-3 h-3' /> System
                        </span>
                      )}
                      {t.description && <div className='text-xs text-muted-foreground'>{t.description}</div>}
                    </td>
                    <td className='p-3 text-xs'>{scopeDisplayName(t.scope)}</td>
                    <td className='p-3 text-xs'>{t.subject}</td>
                    <td className='p-3 text-xs'>v{t.currentVersion}</td>
                    <td className='p-3 text-xs'>
                      {t.systemKey === 'standard'
                        ? 'Every event without its own template'
                        : t.systemKey === 'policy-update'
                          ? 'Default for Policy update'
                          : t.scope.kind === 'account'
                            ? 'Sent directly'
                            : t.assignedEvents.length
                              ? t.assignedEvents.map(eventDisplayName).join(', ')
                              : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableTable>
        </CardContent>
      </Card>

      <div>
        <h2 className='text-base font-semibold flex items-center gap-2'>
          <Mail className='w-4 h-4' /> Template per event
        </h2>
        <p className='text-sm text-muted-foreground mb-3'>
          Events without a choice use “{standard?.name ?? 'Standard notification'}” (or “Policy update announcement”
          for policy updates). Only templates made for the event or general templates can be chosen.
        </p>
        <Card>
          <CardContent className='p-0'>
            <ScrollableTable>
              <table className='w-full text-sm'>
                <tbody>
                  {assignableEvents.map((event) => (
                    <tr key={event} className='border-b last:border-0'>
                      <td className='p-3'>{eventDisplayName(event)}</td>
                      <td className='p-3 text-right'>
                        <select
                          aria-label={`Template for ${eventDisplayName(event)}`}
                          className={SELECT}
                          value={assigned.get(event) ?? ''}
                          disabled={isPending}
                          onChange={(e) => assign(event, e.target.value)}
                        >
                          <option value=''>
                            {event === 'POLICY_UPDATE' ? 'Policy update (system default)' : 'Standard (default)'}
                          </option>
                          {choicesFor(event)
                            .filter((t) => t.systemKey !== 'standard' && t.systemKey !== 'policy-update')
                            .map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.name}
                              </option>
                            ))}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollableTable>
          </CardContent>
        </Card>
      </div>

      <Dialog open={creating} onOpenChange={(o) => !isPending && setCreating(o)}>
        <DialogContent mobileSheet>
          <DialogHeader>
            <DialogTitle>New email template</DialogTitle>
            <DialogDescription>
              It starts as a copy of the standard layout. A template for one event can use that event’s variables; a
              general template can be chosen for any event.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className='space-y-3'>
            <div className='space-y-1'>
              <Label htmlFor='tpl-name'>Name</Label>
              <Input id='tpl-name' value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
            </div>
            <div className='space-y-1'>
              <Label htmlFor='tpl-event'>For</Label>
              <select id='tpl-event' className={`${SELECT} w-full`} value={eventType} onChange={(e) => setEventType(e.target.value)}>
                <option value=''>General (any event)</option>
                {assignableEvents.map((e) => (
                  <option key={e} value={e}>
                    {eventDisplayName(e)}
                  </option>
                ))}
              </select>
            </div>
          </DialogBody>
          <DialogFooter>
            <Button variant='outline' onClick={() => setCreating(false)} disabled={isPending}>
              Cancel
            </Button>
            <Button onClick={create} disabled={isPending || name.trim().length < 3}>
              Create
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
