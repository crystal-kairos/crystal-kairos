/**
 * Built-in email layout for catalogue notifications (P4-02). Since P4-03 emails are rendered from
 * editable templates (`template.service.ts`); this layout is only the last-resort fallback when a
 * template cannot be rendered. Every value is escaped; the message is plain text (blank lines
 * separate paragraphs). The stored `body` keeps what was actually sent.
 */
export function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string,
  )
}

export function getAppBaseUrl(): string {
  const raw = process.env.NEXT_PUBLIC_APP_URL || process.env.NEXTAUTH_URL || 'http://localhost:3000'
  return raw.replace(/^["']|["']$/g, '').trim().replace(/\/+$/, '')
}

export function renderNotificationEmail(params: {
  recipientName: string
  title: string
  message: string
  actionPath?: string | null
  label: string
  alsoInApp?: boolean
}): string {
  const paragraphs = params.message
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p style="margin:0 0 14px;line-height:1.5">${escapeHtml(p).replace(/\n/g, '<br/>')}</p>`)
    .join('')
  const actionUrl = params.actionPath ? `${getAppBaseUrl()}${params.actionPath}` : null
  const button = actionUrl
    ? `<p style="margin:20px 0"><a href="${escapeHtml(actionUrl)}" style="background:#1e3a8a;color:#ffffff;padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block">Open in Crystal Kairos</a></p>`
    : ''
  return (
    `<div style="font-family:Arial,Helvetica,sans-serif;max-width:600px;margin:0 auto;padding:20px;color:#0f172a">` +
    `<h2 style="margin:0 0 16px;color:#1e3a8a">${escapeHtml(params.title)}</h2>` +
    `<p style="margin:0 0 14px">Dear ${escapeHtml(params.recipientName)},</p>` +
    paragraphs +
    button +
    `<hr style="border:none;border-top:1px solid #e2e8f0;margin:20px 0"/>` +
    `<p style="font-size:12px;color:#64748b;margin:0">Crystal Kairos Cooperative Society · ${escapeHtml(params.label)}.` +
    (params.alsoInApp ? ' You can also see this message under Notifications when you sign in.' : '') +
    `</p>` +
    `</div>`
  )
}
