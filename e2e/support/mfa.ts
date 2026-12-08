import { generateSync } from 'otplib'
import { dbGetMfaLastTotpStep } from './db'

/**
 * Generates the next unused 6-digit TOTP code for a user so single-use replay
 * protection (`mfaLastTotpStep`) never causes back-to-back login + step-up calls
 * in the same 30-second window to collide.
 */
export async function generateNextTotpForUser(email: string, rawSecret: string): Promise<string> {
  const mfaLastTotpStep = await dbGetMfaLastTotpStep(email)
  const nowStep = Math.floor(Date.now() / 1000 / 30)
  const minStep = nowStep - 4
  const nextStep =
    typeof mfaLastTotpStep === 'number' ? Math.max(minStep, mfaLastTotpStep + 1) : minStep
  return generateSync({ secret: rawSecret, epoch: nextStep * 30 })
}

/**
 * Generates a TOTP code for the current wall-clock step (used during fresh MFA enrolment).
 */
export function generateCurrentTotp(rawSecret: string): string {
  return generateSync({ secret: rawSecret, epoch: Math.floor(Date.now() / 1000) })
}
