import 'dotenv/config'
import { PrismaPg } from '@prisma/adapter-pg'
import { PrismaClient } from '../generated/prisma/client'

const connectionString = `${process.env.DATABASE_URL}`

const adapter = new PrismaPg({ connectionString })
// Interactive transactions (payment confirmation, wallet application, lateness) run many
// queries; on a hosted database the default 5 s limit is too tight (P2028).
const prisma = new PrismaClient({
  adapter,
  transactionOptions: { maxWait: 10_000, timeout: 30_000 },
})

export { prisma }
