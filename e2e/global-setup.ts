import 'dotenv/config'
import { execFileSync } from 'node:child_process'

export default async function globalSetup() {
  execFileSync('pnpm', ['exec', 'tsx', 'e2e/seed.ts'], {
    stdio: 'inherit',
    env: process.env,
  })
}
