'use server'

import { cookies } from 'next/headers'
import { prisma } from '@/lib/prisma'
import { requireAuthenticatedSession } from '@/lib/authz/guards'
import { toActionErrorResult } from '@/lib/errors/to-action-result'
import { AppError } from '@/lib/errors/app-error'
import {
  getTrustedDeviceDays,
  listActiveTrustedDevices,
  revokeAllTrustedDevices,
  revokeTrustedDevice,
  trustedDeviceCookieName,
} from '@/lib/services/trusted-device.service'
import { TrustedDeviceRevokeReason } from '@/lib/domain/trusted-device'

/**
 * UF-04: the signed-in user's own trusted devices (browsers that skip the MFA login challenge).
 * Everything is scoped to the caller's session; no user id is accepted from the browser.
 */
export async function getMyTrustedDevicesAction() {
  try {
    const actor = await requireAuthenticatedSession()
    const cookieStore = await cookies()
    const [devices, days] = await Promise.all([
      listActiveTrustedDevices({
        userId: actor.id,
        currentRawToken: cookieStore.get(trustedDeviceCookieName())?.value ?? null,
      }),
      getTrustedDeviceDays(),
    ])
    return { success: true, data: { devices, days } }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'getMyTrustedDevicesAction',
      fallbackMessage: 'Unable to load trusted devices.',
    })
    return { success: false, error: err.error, code: err.code }
  }
}

export async function revokeMyTrustedDeviceAction(deviceId: string) {
  try {
    const actor = await requireAuthenticatedSession()
    if (typeof deviceId !== 'string' || !deviceId.trim()) {
      throw new AppError('VALIDATION_ERROR', 'Choose a device to revoke.')
    }
    const revoked = await revokeTrustedDevice({ userId: actor.id, deviceId })
    if (!revoked) {
      throw new AppError('NOT_FOUND', 'That device is not trusted any more.', { statusCode: 404 })
    }
    return { success: true }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'revokeMyTrustedDeviceAction',
      fallbackMessage: 'Failed to revoke the device.',
    })
    return { success: false, error: err.error, code: err.code }
  }
}

export async function revokeAllMyTrustedDevicesAction() {
  try {
    const actor = await requireAuthenticatedSession()
    const count = await prisma.$transaction((tx) =>
      revokeAllTrustedDevices(tx, {
        userId: actor.id,
        reason: TrustedDeviceRevokeReason.USER_REVOKED_ALL,
      }),
    )
    return { success: true, data: { count } }
  } catch (error) {
    const err = toActionErrorResult(error, {
      actionName: 'revokeAllMyTrustedDevicesAction',
      fallbackMessage: 'Failed to revoke trusted devices.',
    })
    return { success: false, error: err.error, code: err.code }
  }
}
