import { z } from "zod"
import { TokenLimit } from "@vindcom/platform-core/schemas/token-limit"
import { ConsoleApiError } from "#lib/console-fetch.ts"

const QuotaLimit = z.strictObject({
  name: z.string().min(1).max(256),
  kind: TokenLimit.ExceededKind,
  blockedUntil: z.iso.datetime({ offset: true }).nullable(),
})

const QuotaDetails = z.looseObject({ limit: QuotaLimit })

export type QuotaLimit = z.infer<typeof QuotaLimit>

export function quotaLimitOf(error: unknown): QuotaLimit | null {
  if (!(error instanceof ConsoleApiError) || error.code !== "quota_exceeded") return null
  const parsed = QuotaDetails.safeParse(error.details)
  return parsed.success ? parsed.data.limit : null
}

export function quotaRefusalText(error: unknown, formatTime: (iso: string) => string): string | null {
  if (!(error instanceof ConsoleApiError) || error.code !== "quota_exceeded") return null
  const limit = quotaLimitOf(error)
  if (!limit) return "A usage limit has been reached."
  const label = limit.kind === "tokens" ? "Token limit" : "Spend limit"
  const resets = limit.blockedUntil ? ` It resets at ${formatTime(limit.blockedUntil)}.` : ""
  return `${label} "${limit.name}" reached.${resets}`
}
