-- OQ-42 / F-01 (fix/account-security-controls): notice to a user whom the owner signed out of every session.
ALTER TYPE "NotificationEventType" ADD VALUE IF NOT EXISTS 'SIGNED_OUT_EVERYWHERE';
