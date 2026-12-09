import 'dotenv/config'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '../generated/prisma/client'
import { normaliseSslMode } from './db/connection-string'

// sslmode=require is already enforced as verify-full by pg; spelling it out silences pg's
// per-connection deprecation warning in the server logs.
const connectionString = normaliseSslMode(`${process.env.DATABASE_URL}`)

const adapter = new PrismaPg({ connectionString })
// Interactive transactions (payment confirmation, wallet application, lateness) run many
// queries; on a hosted database the default 5 s limit is too tight (P2028).
const prisma = new PrismaClient({
  adapter,
  transactionOptions: { maxWait: 10_000, timeout: 30_000 },
})

export { prisma }
