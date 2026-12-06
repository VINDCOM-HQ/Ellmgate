import { z } from "zod"

export const ACCOUNT_SUSPENDED_CODE = "account_suspended"
export const ACCOUNT_SUSPENDED_FALLBACK = "Your account has been suspended by your organisation."
const MAX_MESSAGE_LENGTH = 300

const Message = z.string().trim().min(1).max(MAX_MESSAGE_LENGTH).optional().catch(undefined)

const Suspended = z.object({ code: z.literal(ACCOUNT_SUSPENDED_CODE), message: Message })

const Envelope = z.object({ error: Suspended })

export function accountSuspendedMessage(error: unknown): string | null {
  const coded = Suspended.safeParse(error)
  if (coded.success) return coded.data.message ?? ACCOUNT_SUSPENDED_FALLBACK
  const envelope = Envelope.safeParse(error)
  if (envelope.success) return envelope.data.error.message ?? ACCOUNT_SUSPENDED_FALLBACK
  return null
}
