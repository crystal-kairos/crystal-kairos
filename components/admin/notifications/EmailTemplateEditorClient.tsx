'use client'

import { useEffect, useMemo, useRef, useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { ArrowDown, ArrowLeft, ArrowUp, Copy, History, RotateCcw, Save, Send, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  BLOCK_LABELS,
  type TemplateBlock,
  type TemplateBlockType,
  type TemplateContent,
  validateTemplateContent,
} from '@/features/notification/templates/blocks'
import { eventDisplayName, getVariableSpecs, scopeDisplayName } from '@/features/notification/templates/variables'
import type { TemplateDetail } from '@/features/notification/templates/template.service'
import type { RenderedEmail } from '@/features/notification/templates/renderer'
import {
  deleteTemplateAction,
  duplicateTemplateAction,
  getTemplateAction,
  previewTemplateAction,
  restoreSystemTemplateAction,
  saveTemplateAction,
  sendTemplateTestAction,
} from '@/models/notifications/templates'

type Field = HTMLInputElement | HTMLTextAreaElement

const NEW_BLOCK: Record<TemplateBlockType, TemplateBlock> = {
  heading: { type: 'heading', text: '' },
  paragraph: { type: 'paragraph', text: '' },
  note: { type: 'note', text: '' },
  button: { type: 'button', label: 'Open in Crystal Kairos', url: '{{actionUrl}}' },
  divider: { type: 'divider' },
}

/** Block editor for one email template (P4-03). No raw HTML: blocks, variables, **bold**, [links](url). */
export function EmailTemplateEditorClient({ initial }: { initial: TemplateDetail }) {
  const router = useRouter()
  const [isPending, startTransition] = useTransition()
  const [detail, setDetail] = useState(initial)
  const [name, setName] = useState(initial.name)
  const [description, setDescription] = useState(initial.description ?? '')
  const [content, setContent] = useState<TemplateContent>(initial.content)
  const [preview, setPreview] = useState<RenderedEmail | null>(null)
  const [previewLabel, setPreviewLabel] = useState('Draft')
  const [dialog, setDialog] = useState<null | 'duplicate' | 'delete' | 'restore'>(null)
  const [copyName, setCopyName] = useState(`${initial.name} (copy)`)
  const lastField = useRef<{ el: Field; apply: (value: string) => void } | null>(null)

  const specs = useMemo(() => getVariableSpecs(detail.scope), [detail.scope])
  const check = useMemo(() => validateTemplateContent(content, detail.scope), [content, detail.scope])
  const dirty =
    JSON.stringify(content) !== JSON.stringify(detail.content) ||
    (!detail.isSystem && name !== detail.name) ||
    description !== (detail.description ?? '')

  // Debounced preview of the draft (sample data only; rendered by the same code that sends).
  useEffect(() => {
    if (!check.ok) return
    const handle = setTimeout(async () => {
      const res = await previewTemplateAction({ templateId: detail.id, content })
      if (res.success && res.data.rendered) {
        setPreview(res.data.rendered)
        setPreviewLabel('Draft')
      }
    }, 500)
    return () => clearTimeout(handle)
  }, [content, check.ok, detail.id])

  const reload = async () => {
    const res = await getTemplateAction({ id: detail.id })
    if (res.success) {
      setDetail(res.data)
      setName(res.data.name)
      setDescription(res.data.description ?? '')
      setContent(res.data.content)
    }
  }

  /** Functional update so a variable inserted later never overwrites newer edits of the block. */
  const setBlockField = (index: number, field: 'text' | 'label' | 'url', value: string) =>
    setContent((c) => ({
      ...c,
      blocks: c.blocks.map((b, i) => (i === index ? ({ ...b, [field]: value } as TemplateBlock) : b)),
    }))
  const moveBlock = (index: number, delta: number) =>
    setContent((c) => {
      const blocks = [...c.blocks]
      const target = index + delta
      if (target < 0 || target >= blocks.length) return c
      ;[blocks[index], blocks[target]] = [blocks[target], blocks[index]]
      return { ...c, blocks }
    })
  const removeBlock = (index: number) => setContent((c) => ({ ...c, blocks: c.blocks.filter((_, i) => i !== index) }))
  const addBlock = (type: TemplateBlockType) => setContent((c) => ({ ...c, blocks: [...c.blocks, { ...NEW_BLOCK[type] }] }))

  /** Tracks the focused text field so a variable chip inserts at its cursor. */
  const track = (apply: (value: string) => void) => ({
    onFocus: (e: React.FocusEvent<Field>) => {
      lastField.current = { el: e.currentTarget, apply }
    },
  })
  const insertVariable = (key: string) => {
    const target = lastField.current
    if (!target) return void toast.info('Click into a text field first, then choose a variable.')
    const { el, apply } = target
    const token = `{{${key}}}`
    const start = el.selectionStart ?? el.value.length
    const end = el.selectionEnd ?? el.value.length
    apply(el.value.slice(0, start) + token + el.value.slice(end))
    requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(start + token.length, start + token.length)
    })
  }

  const save = () =>
    startTransition(async () => {
      const res = await saveTemplateAction({
        id: detail.id,
        expectedVersion: detail.currentVersion,
        name: detail.isSystem ? undefined : name,
        description,
        content,
      })
      if (!res.success) return void toast.error(res.error ?? 'Could not save.')
      toast.success(`Saved as revision ${res.data.version}.`)
      await reload()
      router.refresh()
    })

  const sendTest = () =>
    startTransition(async () => {
      const res = await sendTemplateTestAction({ id: detail.id, content })
      if (!res.success) return void toast.error(res.error ?? 'Could not send the test.')
      toast.success('Test email sent to your own address (sample data).')
    })

  const viewVersion = (versionId: string, version: number) =>
    startTransition(async () => {
      const res = await previewTemplateAction({ templateId: detail.id, versionId })
      if (!res.success || !res.data.rendered) return void toast.error(res.success ? 'This revision is not valid.' : res.error)
      setPreview(res.data.rendered)
      setPreviewLabel(`Revision ${version}`)
    })

  const confirmDialog = () =>
    startTransition(async () => {
      if (dialog === 'duplicate') {
        const res = await duplicateTemplateAction({ id: detail.id, name: copyName })
        if (!res.success) return void toast.error(res.error ?? 'Could not duplicate.')
        toast.success('Copy created.')
        setDialog(null)
        router.push(`/admin/notifications/templates/${res.data.id}`)
      } else if (dialog === 'delete') {
        const res = await deleteTemplateAction({ id: detail.id })
        if (!res.success) return void toast.error(res.error ?? 'Could not delete.')
        toast.success('Template deleted.')
        setDialog(null)
        router.push('/admin/notifications/templates')
      } else if (dialog === 'restore') {
        const res = await restoreSystemTemplateAction({ id: detail.id, expectedVersion: detail.currentVersion })
        if (!res.success) return void toast.error(res.error ?? 'Could not restore.')
        toast.success(`Default restored as revision ${res.data.version}.`)
        setDialog(null)
        await reload()
      }
    })

  return (
    <div className='space-y-4'>
      <Link href='/admin/notifications/templates' className='inline-flex items-center gap-1 text-sm text-muted-foreground hover:underline'>
        <ArrowLeft className='w-4 h-4' /> Email templates
      </Link>

      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div>
          <h1 className='text-xl font-semibold'>{detail.name}</h1>
          <p className='text-xs text-muted-foreground'>
            {scopeDisplayName(detail.scope)} · revision {detail.currentVersion}
            {detail.isSystem && ' · system template (cannot be deleted)'}
            {detail.assignedEvents.length > 0 && ` · used by ${detail.assignedEvents.map(eventDisplayName).join(', ')}`}
          </p>
        </div>
        <div className='flex flex-wrap gap-2'>
          <Button variant='outline' onClick={sendTest} disabled={isPending || !check.ok}>
            <Send className='w-4 h-4 mr-1' /> Send test to me
          </Button>
          {detail.scope.kind !== 'account' && (
            <Button variant='outline' onClick={() => setDialog('duplicate')} disabled={isPending}>
              <Copy className='w-4 h-4 mr-1' /> Duplicate
            </Button>
          )}
          {detail.isSystem ? (
            <Button variant='outline' onClick={() => setDialog('restore')} disabled={isPending}>
              <RotateCcw className='w-4 h-4 mr-1' /> Restore default
            </Button>
          ) : (
            <Button variant='outline' onClick={() => setDialog('delete')} disabled={isPending}>
              <Trash2 className='w-4 h-4 mr-1' /> Delete
            </Button>
          )}
          <Button onClick={save} disabled={isPending || !check.ok || !dirty}>
            <Save className='w-4 h-4 mr-1' /> Save revision
          </Button>
        </div>
      </div>

      <div className='grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]'>
        <div className='space-y-4'>
          <Card>
            <CardContent className='p-4 space-y-3'>
              {!detail.isSystem && (
                <div className='space-y-1'>
                  <Label htmlFor='tpl-name'>Name</Label>
                  <Input id='tpl-name' value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
                </div>
              )}
              <div className='space-y-1'>
                <Label htmlFor='tpl-desc'>Description (staff only)</Label>
                <Input id='tpl-desc' value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} />
              </div>
              <div className='space-y-1'>
                <Label htmlFor='tpl-subject'>Subject</Label>
                <Input
                  id='tpl-subject'
                  value={content.subject}
                  maxLength={200}
                  onChange={(e) => setContent((c) => ({ ...c, subject: e.target.value }))}
                  {...track((v) => setContent((c) => ({ ...c, subject: v })))}
                />
              </div>
              <div className='space-y-1'>
                <Label htmlFor='tpl-preview'>Preview text (shown by some inboxes next to the subject)</Label>
                <Input
                  id='tpl-preview'
                  value={content.previewText ?? ''}
                  maxLength={200}
                  onChange={(e) => setContent((c) => ({ ...c, previewText: e.target.value }))}
                  {...track((v) => setContent((c) => ({ ...c, previewText: v })))}
                />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className='p-4 space-y-3'>
              <div className='text-sm font-medium'>Variables</div>
              <p className='text-xs text-muted-foreground'>
                Click a field, then a variable to insert it. Values are filled in when the email is sent. In text,{' '}
                <code>**bold**</code> and <code>[link text](https://…)</code> are allowed.
              </p>
              <div className='flex flex-wrap gap-1.5'>
                {specs.map((s) => (
                  <button
                    key={s.key}
                    type='button'
                    title={s.label}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => insertVariable(s.key)}
                    className='rounded border px-2 py-0.5 text-xs font-mono hover:bg-muted'
                  >
                    {`{{${s.key}}}`}
                    {s.requiredInTemplate && <span className='text-rose-600'> *</span>}
                  </button>
                ))}
              </div>
            </CardContent>
          </Card>

          {content.blocks.map((block, i) => (
            <Card key={i}>
              <CardContent className='p-3 space-y-2'>
                <div className='flex items-center justify-between'>
                  <span className='text-xs font-medium uppercase text-muted-foreground'>{BLOCK_LABELS[block.type]}</span>
                  <div className='flex gap-1'>
                    <Button size='icon' variant='ghost' aria-label='Move up' onClick={() => moveBlock(i, -1)} disabled={i === 0}>
                      <ArrowUp className='w-4 h-4' />
                    </Button>
                    <Button
                      size='icon'
                      variant='ghost'
                      aria-label='Move down'
                      onClick={() => moveBlock(i, 1)}
                      disabled={i === content.blocks.length - 1}
                    >
                      <ArrowDown className='w-4 h-4' />
                    </Button>
                    <Button size='icon' variant='ghost' aria-label='Remove block' onClick={() => removeBlock(i)}>
                      <X className='w-4 h-4' />
                    </Button>
                  </div>
                </div>
                {block.type === 'heading' && (
                  <Input
                    aria-label='Heading text'
                    value={block.text}
                    onChange={(e) => setBlockField(i, 'text', e.target.value)}
                    {...track((v) => setBlockField(i, 'text', v))}
                  />
                )}
                {(block.type === 'paragraph' || block.type === 'note') && (
                  <Textarea
                    aria-label={`${BLOCK_LABELS[block.type]} text`}
                    rows={block.type === 'note' ? 2 : 4}
                    value={block.text}
                    onChange={(e) => setBlockField(i, 'text', e.target.value)}
                    {...track((v) => setBlockField(i, 'text', v))}
                  />
                )}
                {block.type === 'button' && (
                  <div className='grid gap-2 sm:grid-cols-2'>
                    <Input
                      aria-label='Button text'
                      placeholder='Button text'
                      value={block.label}
                      onChange={(e) => setBlockField(i, 'label', e.target.value)}
                      {...track((v) => setBlockField(i, 'label', v))}
                    />
                    <Input
                      aria-label='Button link'
                      placeholder='{{actionUrl}} or https://…'
                      value={block.url}
                      onChange={(e) => setBlockField(i, 'url', e.target.value)}
                      {...track((v) => setBlockField(i, 'url', v))}
                    />
                  </div>
                )}
              </CardContent>
            </Card>
          ))}

          <div className='flex flex-wrap gap-2'>
            {(Object.keys(NEW_BLOCK) as TemplateBlockType[]).map((type) => (
              <Button key={type} size='sm' variant='outline' onClick={() => addBlock(type)} disabled={content.blocks.length >= 30}>
                + {BLOCK_LABELS[type]}
              </Button>
            ))}
          </div>

          {!check.ok && (
            <div className='rounded-md border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-700 dark:text-rose-300 space-y-1'>
              {check.errors.map((e, i) => (
                <div key={i}>{e}</div>
              ))}
            </div>
          )}
        </div>

        <div className='space-y-4'>
          <Card>
            <CardContent className='p-4 space-y-2'>
              <div className='flex items-center justify-between text-sm'>
                <span className='font-medium'>Preview · {previewLabel}</span>
                <span className='text-xs text-muted-foreground'>sample data, not a real member</span>
              </div>
              {preview ? (
                <>
                  <div className='text-xs'>
                    <span className='text-muted-foreground'>Subject:</span> {preview.subject}
                  </div>
                  {preview.previewText && (
                    <div className='text-xs'>
                      <span className='text-muted-foreground'>Preview text:</span> {preview.previewText}
                    </div>
                  )}
                  {/* sandbox without allow-scripts: the rendered email can never run code here */}
                  <iframe
                    title='Email preview'
                    sandbox=''
                    srcDoc={preview.html}
                    className='w-full h-[520px] rounded border bg-white'
                  />
                </>
              ) : (
                <div className='text-xs text-muted-foreground'>Fix the problems on the left to see a preview.</div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardContent className='p-4 space-y-2'>
              <div className='text-sm font-medium flex items-center gap-1'>
                <History className='w-4 h-4' /> Revisions
              </div>
              <ul className='text-xs divide-y'>
                {detail.versions.map((v) => (
                  <li key={v.id} className='flex items-center justify-between py-1.5 gap-2'>
                    <span>
                      v{v.version} · {new Date(v.createdAt).toLocaleString('en-NG')} · {v.createdByName ?? 'System'}
                      {v.version === detail.currentVersion && ' · current'}
                    </span>
                    <Button size='sm' variant='ghost' onClick={() => viewVersion(v.id, v.version)} disabled={isPending}>
                      View
                    </Button>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        </div>
      </div>

      <Dialog open={dialog !== null} onOpenChange={(o) => !o && !isPending && setDialog(null)}>
        <DialogContent mobileSheet>
          <DialogHeader>
            <DialogTitle>
              {dialog === 'duplicate' ? 'Duplicate template' : dialog === 'delete' ? 'Delete template' : 'Restore default'}
            </DialogTitle>
            <DialogDescription>
              {dialog === 'duplicate' && 'The copy starts with the current saved revision and is not used by any event.'}
              {dialog === 'delete' &&
                'The template disappears from the list. Emails already sent keep their content. A template used by an event cannot be deleted.'}
              {dialog === 'restore' && 'Saves the original system wording as a new revision. Earlier revisions stay in the history.'}
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            {dialog === 'duplicate' && (
              <div className='space-y-1'>
                <Label htmlFor='copy-name'>Name of the copy</Label>
                <Input id='copy-name' value={copyName} maxLength={100} onChange={(e) => setCopyName(e.target.value)} />
              </div>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant='outline' onClick={() => setDialog(null)} disabled={isPending}>
              Cancel
            </Button>
            <Button onClick={confirmDialog} disabled={isPending || (dialog === 'duplicate' && copyName.trim().length < 3)}>
              Confirm
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
