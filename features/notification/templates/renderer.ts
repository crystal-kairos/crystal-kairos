/**
 * Email-template renderer (P4-03). Turns a validated block template plus allowlisted variables
 * into email-safe HTML. Every piece of text — template text and variable values — is escaped; the
 * only tags are the ones emitted here; URLs are checked after substitution (http(s)/mailto only).
 * Pure (client-safe): the editor preview and the sender use the same function, so the preview
 * matches what is sent for the same version and variables.
 */
import { INLINE_MARKUP, type TemplateBlock, type TemplateContent, isAllowedLiteralUrl } from './blocks'

export interface RenderedEmail {
  subject: string
  html: string
  previewText: string | null
}

export function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  )
}

const PLACEHOLDER = /\{\{\s*([a-zA-Z][a-zA-Z0-9]*)\s*\}\}/g

/** Plain-text substitution (subject, preview text). Missing values render empty. */
export function substitutePlain(text: string, variables: Record<string, string>): string {
  return text.replace(PLACEHOLDER, (_, name: string) => variables[name] ?? '')
}

/**
 * Escaped substitution. Line breaks (in the template text and in values) become `<br/>`, or a
 * space inside bold text and link labels so a paragraph split never cuts through a tag.
 */
function substituteHtml(text: string, variables: Record<string, string>, inline = false): string {
  const br = (s: string) => escapeHtml(s).replace(/\r?\n/g, inline ? ' ' : '<br/>')
  let out = ''
  let last = 0
  for (const m of text.matchAll(PLACEHOLDER)) {
    out += br(text.slice(last, m.index))
    out += br(variables[m[1]] ?? '')
    last = (m.index ?? 0) + m[0].length
  }
  out += br(text.slice(last))
  return out
}

function resolveUrl(raw: string, variables: Record<string, string>, appUrl: string): string | null {
  const url = substitutePlain(raw.trim(), variables).trim()
  if (!url) return null
  if (url.startsWith('/') && !url.startsWith('//')) {
    return isAllowedLiteralUrl(url) ? `${appUrl}${url}` : null
  }
  return isAllowedLiteralUrl(url) && !url.startsWith('/') ? url : null
}

/** Inline text: escaped text, `**bold**` and `[label](url)`; markup in variable values is inert. */
function renderInline(text: string, variables: Record<string, string>, appUrl: string, linkColor: string): string {
  let out = ''
  let last = 0
  for (const m of text.matchAll(INLINE_MARKUP)) {
    out += substituteHtml(text.slice(last, m.index), variables)
    if (m[1] !== undefined) {
      out += `<strong>${substituteHtml(m[1], variables, true)}</strong>`
    } else {
      const label = substituteHtml(m[2], variables, true)
      const href = resolveUrl(m[3], variables, appUrl)
      out += href ? `<a href="${escapeHtml(href)}" style="color:${linkColor}">${label}</a>` : label
    }
    last = (m.index ?? 0) + m[0].length
  }
  out += substituteHtml(text.slice(last), variables)
  return out
}

function isBlank(html: string): boolean {
  return html.replace(/<br\/>/g, '').replace(/<[^>]+>/g, '').trim() === ''
}

const BRAND = '#1e3a8a'

function renderBlock(block: TemplateBlock, variables: Record<string, string>, appUrl: string): string {
  switch (block.type) {
    case 'heading': {
      const inner = renderInline(block.text, variables, appUrl, BRAND)
      return isBlank(inner) ? '' : `<h2 style="margin:0 0 16px;color:${BRAND};font-size:20px">${inner}</h2>`
    }
    case 'paragraph': {
      // A blank line inside a paragraph (or inside a multi-paragraph value) starts a new paragraph.
      const inner = renderInline(block.text, variables, appUrl, BRAND)
      return inner
        .split(/(?:<br\/>\s*){2,}/)
        .filter((p) => !isBlank(p))
        .map((p) => `<p style="margin:0 0 14px;line-height:1.5">${p.trim()}</p>`)
        .join('')
    }
    case 'note': {
      const inner = renderInline(block.text, variables, appUrl, '#64748b')
      return isBlank(inner) ? '' : `<p style="font-size:12px;color:#64748b;margin:0 0 8px;line-height:1.4">${inner}</p>`
    }
    case 'button': {
      const href = resolveUrl(block.url, variables, appUrl)
      const label = substituteHtml(block.label, variables)
      if (!href || isBlank(label)) return ''
      return (
        `<p style="margin:20px 0"><a href="${escapeHtml(href)}" style="background:${BRAND};color:#ffffff;` +
        `padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block">${label}</a></p>`
      )
    }
    case 'divider':
      return '<hr style="border:none;border-top:1px solid #e2e8f0;margin:20px 0"/>'
  }
}

/**
 * Renders a template. `variables` must already be allowlisted (`assertAllowedVariables`); a
 * variable the template uses but the sender did not pass renders empty, and a block that ends up
 * empty (or a button without a valid link) is left out.
 */
export function renderEmailTemplate(
  content: TemplateContent,
  variables: Record<string, string>,
  options: { appUrl: string },
): RenderedEmail {
  const appUrl = options.appUrl.replace(/\/+$/, '')
  const subject = substitutePlain(content.subject, variables).replace(/[\r\n]+/g, ' ').trim().slice(0, 300)
  const previewText = content.previewText
    ? substitutePlain(content.previewText, variables).replace(/\s+/g, ' ').trim() || null
    : null
  const body = content.blocks.map((b) => renderBlock(b, variables, appUrl)).join('')
  const preheader = previewText
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(previewText)}</div>`
    : ''
  const html =
    `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;padding:20px;color:#0f172a">` +
    preheader +
    body +
    `</div>`
  return { subject, html, previewText }
}
