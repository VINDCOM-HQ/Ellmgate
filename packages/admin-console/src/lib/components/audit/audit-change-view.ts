import { z } from "zod"

const FieldName = z.string().min(1).max(128)

const ChangeDetail = z.object({
  v: z.literal(1),
  fields: z.array(FieldName).max(200),
  masked: z.array(FieldName).max(200),
  valuesDigest: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  restoreOf: z.string().uuid().optional(),
})

const DetailsWithChange = z.object({ change: ChangeDetail })

export type AuditChangeView = {
  readonly fields: readonly string[]
  readonly masked: ReadonlySet<string>
  readonly valuesRecorded: boolean
  readonly restoreOf: string | null
}

export function auditChangeOf(details: unknown): AuditChangeView | null {
  const parsed = DetailsWithChange.safeParse(details)
  if (!parsed.success) return null
  const change = parsed.data.change
  return {
    fields: change.fields,
    masked: new Set(change.masked),
    valuesRecorded: change.valuesDigest !== undefined,
    restoreOf: change.restoreOf ?? null,
  }
}

export const VISIBLE_FIELD_COUNT = 6

export function changedFieldsText(change: AuditChangeView): string {
  if (change.fields.length === 0) return "No stored field changed"
  const shown = change.fields.slice(0, VISIBLE_FIELD_COUNT).join(", ")
  const hidden = change.fields.length - VISIBLE_FIELD_COUNT
  return hidden > 0 ? `Changed: ${shown} and ${hidden} more` : `Changed: ${shown}`
}
