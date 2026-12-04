/**
 * Controlled block format of an email template (P4-03, owner decision: block editor, no raw HTML).
 *
 * Admins never write HTML. A template is a subject, an optional preview text and a list of blocks;
 * text may contain `{{variable}}` placeholders, `**bold**` and `[link text](url)`. Only the
 * renderer emits tags, so there is nothing to sanitise beyond escaping text and checking URLs.
 * Pure module (client-safe): the editor runs the same validation as the server.
 */
import { z } from 'zod'
import {
  type TemplateScope,
  VARIABLE_NAME_PATTERN,
  getVariableSpecs,
} from './variables'

export const TEMPLATE_LIMITS = {
  name: 100,
  description: 500,
  subject: 200,
  previewText: 200,
  blocks: 30,
  text: 2000,
  buttonLabel: 80,
  url: 500,
} as const

export const templateBlockSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('heading'), text: z.string().max(TEMPLATE_LIMITS.text) }),
  z.object({ type: z.literal('paragraph'), text: z.string().max(TEMPLATE_LIMITS.text) }),
  z.object({ type: z.literal('note'), text: z.string().max(TEMPLATE_LIMITS.text) }),
  z.object({
    type: z.literal('button'),
    label: z.string().max(TEMPLATE_LIMITS.buttonLabel),
    url: z.string().max(TEMPLATE_LIMITS.url),
  }),
  z.object({ type: z.literal('divider') }),
])
export type TemplateBlock = z.infer<typeof templateBlockSchema>
export type TemplateBlockType = TemplateBlock['type']

export const templateContentSchema = z.object({
  subject: z.string().max(TEMPLATE_LIMITS.subject),
  previewText: z.string().max(TEMPLATE_LIMITS.previewText).nullable().optional(),
  blocks: z.array(templateBlockSchema).max(TEMPLATE_LIMITS.blocks),
})
export type TemplateContent = z.infer<typeof templateContentSchema>

export const BLOCK_LABELS: Record<TemplateBlockType, string> = {
  heading: 'Heading',
  paragraph: 'Paragraph',
  note: 'Small print',
  button: 'Button link',
  divider: 'Divider',
}

const PLACEHOLDER = /\{\{\s*([^{}]*?)\s*\}\}/g
/** `**bold**` or `[label](url)` (url without spaces or parentheses). */
export const INLINE_MARKUP = /\*\*(.+?)\*\*|\[([^\]\n]+)\]\(([^()\s]+)\)/g

export function placeholdersIn(text: string): string[] {
  return [...text.matchAll(PLACEHOLDER)].map((m) => m[1])
}

/** A URL a template may contain literally: http(s), mailto or an app path starting with `/`. */
export function isAllowedLiteralUrl(url: string): boolean {
  if (/^https?:\/\/[^\s"'<>]+$/i.test(url)) return true
  if (/^mailto:[^\s"'<>]+$/i.test(url)) return true
  return /^\/(?!\/)[^\s"'<>\\]*$/.test(url)
}

/** A URL slot holds either a literal allowed URL or exactly one url-kind placeholder. */
function urlPlaceholderName(url: string): string | null {
  const m = /^\{\{\s*([^{}]*?)\s*\}\}$/.exec(url.trim())
  return m ? m[1] : null
}

export interface TemplateValidationResult {
  ok: boolean
  errors: string[]
  /** Variables the template uses, in first-use order. */
  variables: string[]
}

/**
 * Checks a template against the variable allowlist of its scope: unknown or malformed variables,
 * required variables missing, URLs with a disallowed scheme, empty content.
 */
export function validateTemplateContent(input: unknown, scope: TemplateScope): TemplateValidationResult {
  const parsed = templateContentSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join('.') || 'template'}: ${i.message}`), variables: [] }
  }
  const content = parsed.data
  const specs = getVariableSpecs(scope)
  const byKey = new Map(specs.map((s) => [s.key, s]))
  const errors: string[] = []
  const used: string[] = []

  const checkText = (text: string, where: string) => {
    const withoutPlaceholders = text.replace(PLACEHOLDER, '')
    if (withoutPlaceholders.includes('{{') || withoutPlaceholders.includes('}}')) {
      errors.push(`${where}: a variable is not closed, write it as {{name}}.`)
    }
    for (const name of placeholdersIn(text)) {
      if (!VARIABLE_NAME_PATTERN.test(name)) {
        errors.push(`${where}: "{{${name}}}" is not a valid variable name.`)
      } else if (!byKey.has(name)) {
        errors.push(`${where}: unsupported variable {{${name}}}.`)
      } else if (!used.includes(name)) {
        used.push(name)
      }
    }
  }

  const checkUrl = (url: string, where: string) => {
    const trimmed = url.trim()
    if (!trimmed) {
      errors.push(`${where}: the link address is empty.`)
      return
    }
    const name = urlPlaceholderName(trimmed)
    if (name !== null) {
      const spec = byKey.get(name)
      if (!spec) errors.push(`${where}: unsupported variable {{${name}}}.`)
      else if (spec.kind !== 'url') errors.push(`${where}: {{${name}}} is not a link and cannot be used as a link address.`)
      else if (!used.includes(name)) used.push(name)
      return
    }
    if (trimmed.includes('{{')) {
      errors.push(`${where}: a link address must be a full address or a single link variable such as {{actionUrl}}.`)
      return
    }
    if (!isAllowedLiteralUrl(trimmed)) {
      errors.push(`${where}: only https://, http://, mailto: or app paths starting with / are allowed.`)
    }
  }

  if (!content.subject.trim()) errors.push('Subject: enter a subject.')
  checkText(content.subject, 'Subject')
  if (content.previewText) checkText(content.previewText, 'Preview text')
  if (content.blocks.length === 0) errors.push('Add at least one block.')

  content.blocks.forEach((block, i) => {
    const where = `Block ${i + 1} (${BLOCK_LABELS[block.type]})`
    switch (block.type) {
      case 'heading':
      case 'paragraph':
      case 'note': {
        if (!block.text.trim()) errors.push(`${where}: the text is empty.`)
        for (const m of block.text.matchAll(INLINE_MARKUP)) {
          if (m[3] !== undefined) checkUrl(m[3], `${where} link`)
        }
        // Placeholders anywhere in the text (link labels included); link URLs were checked above.
        checkText(block.text.replace(INLINE_MARKUP, (all, bold, label) => (bold ?? label ?? '')), where)
        break
      }
      case 'button':
        if (!block.label.trim()) errors.push(`${where}: the button text is empty.`)
        checkText(block.label, where)
        checkUrl(block.url, where)
        break
      case 'divider':
        break
    }
  })

  for (const spec of specs) {
    if (spec.requiredInTemplate && !used.includes(spec.key)) {
      errors.push(`The template must use {{${spec.key}}} (${spec.label}).`)
    }
  }

  return { ok: errors.length === 0, errors, variables: used }
}
