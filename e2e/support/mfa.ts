import { generateSync } from 'otplib'
import { dbGetMfaLastTotpStep } from './db'

/**
 * Steps the e2e server accepts on either side of "now". It runs with
 * `MFA_EPOCH_TOLERANCE_SECONDS=300` (±10 steps, `playwright.config.ts`); keep a margin so a
 * code is still inside the window when the server checks it.
 */
const ACCEPTED_STEPS_EACH_SIDE = 8

const currentStep = () => Math.floor(Date.now() / 1000 / 30)

/**
 * Generates the next unused 6-digit TOTP code for a user so single-use replay
 * protection (`mfaLastTotpStep`) never causes back-to-back login + step-up calls
 * in the same 30-second window to collide.
 *
 * Every accepted code moves `mfaLastTotpStep` forward by one, so an account used many times in
 * a short run gets ahead of the clock. When the next unused step would fall outside the window
 * the server accepts, wait for the clock to catch up instead of sending a code it rejects.
 */
export async function generateNextTotpForUser(email: string, rawSecret: string): Promise<string> {
  const mfaLastTotpStep = await dbGetMfaLastTotpStep(email)
  const minStep = currentStep() - ACCEPTED_STEPS_EACH_SIDE
  const nextStep =
    typeof mfaLastTotpStep === 'number' ? Math.max(minStep, mfaLastTotpStep + 1) : minStep

  while (nextStep > currentStep() + ACCEPTED_STEPS_EACH_SIDE) {
    await new Promise((r) => setTimeout(r, 1_000))
  }
  return generateSync({ secret: rawSecret, epoch: nextStep * 30 })
}

/**
 * Generates a TOTP code for the current wall-clock step (used during fresh MFA enrolment).
 */
export function generateCurrentTotp(rawSecret: string): string {
  return generateSync({ secret: rawSecret, epoch: Math.floor(Date.now() / 1000) })
}
