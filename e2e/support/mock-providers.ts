/**
 * Local in-memory HTTP mock server for Cloudinary, Resend, and E2E test-DB helpers
 * used ONLY during Playwright E2E tests.
 *
 * Neither Cloudinary nor Resend SDK requires any changes to application code:
 * - Cloudinary SDK honors `CLOUDINARY_URL=...&upload_prefix=http://127.0.0.1:4010/cloudinary`
 *   for both `upload_stream` and `private_download_url`.
 * - Resend SDK honors `RESEND_BASE_URL=http://127.0.0.1:4010/resend`.
 * - E2E test-DB helper endpoints (`/__e2e/db`) run under `tsx` (ESM-native) so Playwright specs
 *   can query the isolated test DB through Prisma without importing Prisma 7 ESM inside
 *   Playwright's CommonJS test loader.
 */
import 'dotenv/config'
import http from 'node:http'
import crypto from 'node:crypto'
import { prisma } from '@/lib/prisma'
import { AdminPermission } from '@/generated/prisma/enums'
import { assertIsolatedTestDatabase } from '@/tests/support/test-db'
import { createTinyPdfBuffer, createTinyPngBuffer } from './files'

assertIsolatedTestDatabase()

const PORT = Number(process.env.E2E_MOCK_PROVIDERS_PORT || 4010)
const HOST = '127.0.0.1'

interface StoredMockAsset {
  publicId: string
  buffer: Buffer
  contentType: string
  format: string
  resourceType: string
}

export interface CapturedEmail {
  id: string
  from: string
  to: string[]
  subject: string
  html: string
  idempotencyKey?: string
  receivedAt: string
}

const assets = new Map<string, StoredMockAsset>()
const emails: CapturedEmail[] = []

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function parseMultipartFormData(
  body: Buffer,
  contentType: string,
): { fields: Record<string, string>; file?: { filename: string; contentType: string; buffer: Buffer } } {
  const match = contentType.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i)
  const fields: Record<string, string> = {}
  if (!match) return { fields }

  const boundary = `--${match[1] || match[2]}`
  const boundaryBuf = Buffer.from(boundary)
  const headerSep = Buffer.from('\r\n\r\n')

  let pos = body.indexOf(boundaryBuf)
  let file: { filename: string; contentType: string; buffer: Buffer } | undefined

  while (pos !== -1) {
    const partStart = pos + boundaryBuf.length
    if (body[partStart] === 45 && body[partStart + 1] === 45) break

    const nextBoundary = body.indexOf(boundaryBuf, partStart)
    if (nextBoundary === -1) break

    const rawPartStart = body[partStart] === 13 && body[partStart + 1] === 10 ? partStart + 2 : partStart
    const rawPartEnd =
      body[nextBoundary - 2] === 13 && body[nextBoundary - 1] === 10 ? nextBoundary - 2 : nextBoundary

    const part = body.subarray(rawPartStart, rawPartEnd)
    const sepIdx = part.indexOf(headerSep)
    if (sepIdx !== -1) {
      const headersText = part.subarray(0, sepIdx).toString('utf8')
      const content = part.subarray(sepIdx + 4)

      const nameMatch = headersText.match(/name="([^"]+)"/i)
      const filenameMatch = headersText.match(/filename="([^"]*)"/i)
      const partCtMatch = headersText.match(/content-type:\s*([^\r\n]+)/i)

      if (nameMatch) {
        const name = nameMatch[1]
        if (filenameMatch) {
          file = {
            filename: filenameMatch[1] || 'upload.bin',
            contentType: (partCtMatch?.[1] || 'application/octet-stream').trim(),
            buffer: Buffer.from(content),
          }
        } else {
          fields[name] = content.toString('utf8')
        }
      }
    }
    pos = nextBoundary
  }

  return { fields, file }
}

function inferFormat(buffer: Buffer, filename?: string): { format: string; contentType: string } {
  if (buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === '%PDF') {
    return { format: 'pdf', contentType: 'application/pdf' }
  }
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return { format: 'png', contentType: 'image/png' }
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { format: 'jpg', contentType: 'image/jpeg' }
  }
  const ext = filename?.split('.').pop()?.toLowerCase()
  if (ext === 'pdf') return { format: 'pdf', contentType: 'application/pdf' }
  if (ext === 'jpg' || ext === 'jpeg') return { format: 'jpg', contentType: 'image/jpeg' }
  return { format: 'png', contentType: 'image/png' }
}

type DbActionPayload =
  | { op: 'getUserByEmail'; email: string }
  | { op: 'getMfaLastTotpStep'; email: string }
  | { op: 'findSavingsProductByTitle'; title: string }
  | { op: 'findActiveSavingsByUser'; userId: string }
  | { op: 'findEAjoGroupByTitle'; title: string }
  | { op: 'findRecoveryCaseByBorrower'; borrowerId: string }
  | { op: 'updateRecoveryNoticeDeadline'; caseId: string; date: string }
  | { op: 'findSampleAdminEntities' }
  | { op: 'setAdminPermissions'; adminUserId: string; grantedById: string; permissions: string[] }

async function handleDbAction(payload: DbActionPayload): Promise<unknown> {
  switch (payload.op) {
    case 'getUserByEmail':
      return prisma.user.findUnique({
        where: { email: payload.email.toLowerCase() },
        select: { id: true, email: true, name: true, role: true },
      })
    case 'getMfaLastTotpStep':
      return prisma.user.findUnique({
        where: { email: payload.email.toLowerCase() },
        select: { mfaLastTotpStep: true },
      })
    case 'findSavingsProductByTitle':
      return prisma.savingsProduct.findFirst({
        where: { title: payload.title },
        select: { id: true, type: true },
      })
    case 'findActiveSavingsByUser':
      return prisma.savings.findFirst({
        where: { userId: payload.userId, status: 'ACTIVE' },
        select: { id: true },
      })
    case 'findEAjoGroupByTitle':
      return prisma.eAjoGroup.findFirst({
        where: { title: payload.title },
        select: { id: true, title: true },
      })
    case 'findRecoveryCaseByBorrower':
      return prisma.recoveryCase.findFirst({
        where: { borrowerId: payload.borrowerId },
        orderBy: { createdAt: 'desc' },
        select: { id: true, status: true },
      })
    case 'updateRecoveryNoticeDeadline':
      await prisma.recoveryCase.update({
        where: { id: payload.caseId },
        data: { noticeDeadline: new Date(`${payload.date}T00:00:00.000Z`) },
      })
      return { ok: true }
    case 'findSampleAdminEntities': {
      const [loan, savings, group] = await Promise.all([
        prisma.loan.findFirst({ select: { id: true } }),
        prisma.savings.findFirst({ select: { id: true } }),
        prisma.eAjoGroup.findFirst({ select: { id: true } }),
      ])
      return { loanId: loan?.id ?? null, savingsId: savings?.id ?? null, groupId: group?.id ?? null }
    }
    case 'setAdminPermissions': {
      await prisma.adminPermissionGrant.deleteMany({ where: { adminUserId: payload.adminUserId } })
      if (payload.permissions.length > 0) {
        await prisma.adminPermissionGrant.createMany({
          data: payload.permissions.map((permission) => ({
            adminUserId: payload.adminUserId,
            permission: permission as AdminPermission,
            grantedById: payload.grantedById,
          })),
        })
      }
      return { ok: true }
    }
  }
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url || '/', `http://${HOST}:${PORT}`)
  const pathname = reqUrl.pathname

  // 1. Health, email inspection, and E2E test-DB helper endpoints
  if (req.method === 'GET' && pathname === '/__e2e/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true, assets: assets.size, emails: emails.length }))
    return
  }

  if (req.method === 'GET' && pathname === '/__e2e/emails') {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ emails }))
    return
  }

  if (req.method === 'DELETE' && pathname === '/__e2e/emails') {
    emails.length = 0
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ cleared: true }))
    return
  }

  if (req.method === 'POST' && pathname === '/__e2e/db') {
    try {
      const raw = await readBody(req)
      const payload = JSON.parse(raw.toString('utf8') || '{}') as DbActionPayload
      const data = await handleDbAction(payload)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ data }))
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }))
    }
    return
  }

  // 2. Mock Resend API: POST /resend/emails
  if (req.method === 'POST' && (pathname === '/resend/emails' || pathname === '/emails')) {
    try {
      const raw = await readBody(req)
      const payload = JSON.parse(raw.toString('utf8') || '{}') as {
        from?: string
        to?: string | string[]
        subject?: string
        html?: string
      }
      const id = `re_e2e_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`
      const toList = Array.isArray(payload.to) ? payload.to : payload.to ? [payload.to] : []
      emails.push({
        id,
        from: payload.from || '',
        to: toList,
        subject: payload.subject || '',
        html: payload.html || '',
        idempotencyKey: typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined,
        receivedAt: new Date().toISOString(),
      })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ id }))
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ message: 'Invalid JSON payload' }))
    }
    return
  }

  // 3. Mock Cloudinary Upload: POST /cloudinary/v1_1/:cloud/:resourceType/upload
  const uploadMatch = pathname.match(/^\/cloudinary\/v1_1\/[^/]+\/([^/]+)\/upload$/)
  if (req.method === 'POST' && uploadMatch) {
    const resourceType = uploadMatch[1] || 'image'
    const raw = await readBody(req)
    const contentType = req.headers['content-type'] || ''
    const { fields, file } = parseMultipartFormData(raw, contentType)

    const folder = (fields.folder || 'crystal-kairos/receipts').replace(/^\/+|\/+$/g, '')
    const randomId = crypto.randomBytes(8).toString('hex')
    const publicId = `${folder}/${randomId}`
    const buf = file?.buffer ?? createTinyPngBuffer()
    const inferred = inferFormat(buf, file?.filename)

    assets.set(publicId, {
      publicId,
      buffer: buf,
      contentType: inferred.contentType,
      format: inferred.format,
      resourceType,
    })

    const secureUrl = `http://${HOST}:${PORT}/cloudinary/files/${encodeURIComponent(publicId)}`
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        asset_id: randomId,
        public_id: publicId,
        version: Math.floor(Date.now() / 1000),
        resource_type: resourceType,
        type: fields.type || 'authenticated',
        format: inferred.format,
        bytes: buf.length,
        url: secureUrl,
        secure_url: secureUrl,
      }),
    )
    return
  }

  // 4. Mock Cloudinary Private Download: GET /cloudinary/v1_1/:cloud/:resourceType/download
  const downloadMatch = pathname.match(/^\/cloudinary\/v1_1\/[^/]+\/([^/]+)\/download$/)
  if (req.method === 'GET' && downloadMatch) {
    const publicId = reqUrl.searchParams.get('public_id') || ''
    const format = (reqUrl.searchParams.get('format') || 'pdf').toLowerCase()
    const asset = assets.get(publicId)
    if (asset) {
      res.writeHead(200, { 'Content-Type': asset.contentType })
      res.end(asset.buffer)
      return
    }
    const fallbackBuf = format === 'pdf' ? createTinyPdfBuffer('seeded-fallback') : createTinyPngBuffer()
    const fallbackCt = format === 'pdf' ? 'application/pdf' : 'image/png'
    res.writeHead(200, { 'Content-Type': fallbackCt })
    res.end(fallbackBuf)
    return
  }

  // 5. Direct file retrieval fallback
  if (req.method === 'GET' && pathname.startsWith('/cloudinary/files/')) {
    const publicId = decodeURIComponent(pathname.slice('/cloudinary/files/'.length))
    const asset = assets.get(publicId)
    if (asset) {
      res.writeHead(200, { 'Content-Type': asset.contentType })
      res.end(asset.buffer)
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/pdf' })
    res.end(createTinyPdfBuffer('direct-fallback'))
    return
  }

  res.writeHead(404, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ error: `Not found: ${req.method} ${pathname}` }))
})

server.listen(PORT, HOST, () => {
  console.log(`[e2e-mock-providers] listening on http://${HOST}:${PORT}`)
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close(async () => {
      await prisma.$disconnect().catch(() => {})
      process.exit(0)
    })
  })
}
