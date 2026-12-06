import { z } from "zod"

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/

const GROUP_BY_VALUES = ["day", "model", "user", "agent", "department"] as const

const GROUP_BY_ALIASES: Record<string, (typeof GROUP_BY_VALUES)[number]> = {
  daily: "day",
  days: "day",
  models: "model",
  users: "user",
  agents: "agent",
  departments: "department",
}

function optionalIsoDate(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  if (!ISO_DATE_PATTERN.test(trimmed)) return undefined
  return trimmed
}

function optionalDays(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value)) return value
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  if (!/^\d+$/.test(trimmed)) return undefined
  const parsed = Number.parseInt(trimmed, 10)
  if (parsed < 1 || parsed > 365) return undefined
  return parsed
}

function optionalGroupBy(value: unknown): (typeof GROUP_BY_VALUES)[number] | undefined {
  if (typeof value !== "string") return undefined
  const normalized = value.trim().toLowerCase()
  if ((GROUP_BY_VALUES as readonly string[]).includes(normalized)) {
    return normalized as (typeof GROUP_BY_VALUES)[number]
  }
  return GROUP_BY_ALIASES[normalized]
}

export function normalizeUsageToolInput(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {}
  }

  const raw = value as Record<string, unknown>
  const normalized: Record<string, unknown> = {}

  const from = optionalIsoDate(raw.from)
  if (from) normalized.from = from

  const to = optionalIsoDate(raw.to)
  if (to) normalized.to = to

  const days = optionalDays(raw.days)
  if (days !== undefined) normalized.days = days

  const groupBy = optionalGroupBy(raw.groupBy)
  if (groupBy) normalized.groupBy = groupBy

  return normalized
}

export const usageToolInputSchema = z.preprocess(
  normalizeUsageToolInput,
  z.object({
    from: z.string().regex(ISO_DATE_PATTERN).optional(),
    to: z.string().regex(ISO_DATE_PATTERN).optional(),
    days: z.number().int().min(1).max(365).optional(),
    groupBy: z.enum(GROUP_BY_VALUES).default("day"),
  }),
)

export type UsageToolInput = z.infer<typeof usageToolInputSchema>

export function isoDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10)
}

export function resolveUsageDateRange(input: Pick<UsageToolInput, "from" | "to" | "days">): {
  from: string
  to: string
} {
  const to = input.to ?? isoDateOnly(new Date())
  if (input.from) {
    return { from: input.from, to }
  }
  const days = input.days ?? 30
  const anchor = new Date(`${to}T00:00:00.000Z`)
  const fromDate = new Date(anchor)
  fromDate.setUTCDate(fromDate.getUTCDate() - (days - 1))
  return { from: isoDateOnly(fromDate), to }
}
