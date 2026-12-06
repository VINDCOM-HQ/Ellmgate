import { z } from "zod"
import { ContextPolicy } from "@vindcom/platform-core/schemas/context-policy"

export const COMPACTED_NOTICE = ContextPolicy.COMPACTED_NOTICE

export const CONTEXT_OVERFLOW_CODE = "context_length_exceeded"
export const QUOTA_EXCEEDED_CODE = "quota_exceeded"
export const ACCOUNT_SUSPENDED_CODE = "account_suspended"

const TurnFailure = z.object({ code: z.string(), message: z.string().optional() })

function failureMessage(error: unknown, code: string): string | null | undefined {
  const parsed = TurnFailure.safeParse(error)
  if (!parsed.success || parsed.data.code !== code) return undefined
  const message = parsed.data.message?.trim()
  return message && message.length > 0 ? message : null
}

export function isContextOverflowError(error: unknown): boolean {
  return failureMessage(error, CONTEXT_OVERFLOW_CODE) !== undefined
}

export function contextOverflowMessage(error: unknown): string | null {
  const message = failureMessage(error, CONTEXT_OVERFLOW_CODE)
  if (message === undefined) return null
  return message ?? ContextPolicy.OVERFLOW_MESSAGE
}

export const QUOTA_EXCEEDED_FALLBACK = "Usage limit reached. Contact your administrator to continue."

export function quotaExceededMessage(error: unknown): string | null {
  const message = failureMessage(error, QUOTA_EXCEEDED_CODE)
  if (message === undefined) return null
  return message ?? QUOTA_EXCEEDED_FALLBACK
}

export const ACCOUNT_SUSPENDED_FALLBACK = "Your account has been suspended by your organisation."
const MAX_SUSPENDED_MESSAGE_LENGTH = 300

const SuspendedMessage = z.string().trim().min(1).max(MAX_SUSPENDED_MESSAGE_LENGTH).optional().catch(undefined)

const FlatSuspendedError = z.object({
  code: z.literal(ACCOUNT_SUSPENDED_CODE),
  message: SuspendedMessage,
})

const NestedSuspendedError = z.object({ error: FlatSuspendedError })

export function accountSuspendedMessage(error: unknown): string | null {
  const flat = FlatSuspendedError.safeParse(error)
  if (flat.success) return flat.data.message ?? ACCOUNT_SUSPENDED_FALLBACK
  const nested = NestedSuspendedError.safeParse(error)
  if (nested.success) return nested.data.error.message ?? ACCOUNT_SUSPENDED_FALLBACK
  return null
}
