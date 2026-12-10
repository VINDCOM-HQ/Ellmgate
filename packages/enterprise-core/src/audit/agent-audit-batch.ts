import z from "zod"
import { AGENT_AUDIT_AGENT_TYPES } from "@vindcom/platform-core/enterprise-contracts/audit-upstream-batch"
import { DeviceAuditBatch } from "@vindcom/platform-core/device-api/audit-batch"
import { DeviceAuditRecord } from "@vindcom/platform-core/security/device-audit-record"
import { AuditEvent } from "./event-schema"
import type { EventCategory } from "./event-ids"

export namespace AgentAuditBatch {
  export const MAX_BATCH_SIZE = DeviceAuditBatch.MAX_BATCH_SIZE
  export const MAX_RECORD_BYTES = DeviceAuditRecord.MAX_LINE_BYTES

  const Sequence = z.number().int().nonnegative()

  const RecordLine = z
    .string()
    .min(1)
    .refine((line) => new TextEncoder().encode(line).byteLength <= MAX_RECORD_BYTES, {
      message: `A device record is at most ${MAX_RECORD_BYTES} bytes`,
    })

  export const LegacyEntry = z
    .strictObject({
      sequence: Sequence,
      event: AuditEvent.Event,
    })
    .meta({ ref: "AgentAuditEntry" })

  export type LegacyEntry = z.infer<typeof LegacyEntry>

  export const SignedEntry = z
    .strictObject({
      sequence: Sequence,
      record: RecordLine,
    })
    .meta({ ref: "AgentAuditSignedEntry" })

  export type SignedEntry = z.infer<typeof SignedEntry>

  export const Entry = z.union([LegacyEntry, SignedEntry])

  export type Entry = z.infer<typeof Entry>

  export const AgentType = z.enum(AGENT_AUDIT_AGENT_TYPES)

  export type AgentType = z.infer<typeof AgentType>

  export const Batch = z
    .strictObject({
      deviceId: z.string().min(1).max(128),
      agentType: AgentType,
      events: z.array(Entry).min(1).max(MAX_BATCH_SIZE),
    })
    .meta({ ref: "AgentAuditBatch" })

  export type Batch = z.infer<typeof Batch>

  export type RecordProblem = DeviceAuditRecord.Problem | "mismatched" | "invalid_event"

  export type EventSummary = {
    readonly eventId: number
    readonly category: string
    readonly action: string
  }

  export type DeviceRecord = {
    readonly hash: string
    readonly prev: string
    readonly key: string
    readonly line: string
  }

  export type Normalised =
    | { readonly kind: "unsigned"; readonly sequence: number; readonly event: AuditEvent.Event }
    | {
        readonly kind: "verified"
        readonly sequence: number
        readonly event: AuditEvent.Event
        readonly record: DeviceRecord
      }
    | {
        readonly kind: "invalid"
        readonly sequence: number
        readonly problem: RecordProblem
        readonly summary: EventSummary | null
      }

  function isLegacy(entry: Entry): entry is LegacyEntry {
    return "event" in entry
  }

  function catalogueId(category: string, action: string): number {
    return AuditEvent.resolveEventId(category as EventCategory, action)
  }

  function hasCatalogueId(event: AuditEvent.Event): boolean {
    return event.eventId === catalogueId(event.category, event.action)
  }

  export function firstMismatchedEventId(batch: Batch): number {
    return batch.events.findIndex((entry) => isLegacy(entry) && !hasCatalogueId(entry.event))
  }

  const CATEGORIES: ReadonlySet<string> = new Set(AuditEvent.Event.options.map((option) => option.shape.category.value))

  const LooseSummary = z.object({
    event: z.object({
      eventId: z.number().int(),
      category: z.string().max(64),
      action: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
    }),
  })

  export function summaryOf(line: string): EventSummary | null {
    const parsed = (() => {
      try {
        return LooseSummary.safeParse(JSON.parse(line))
      } catch {
        return null
      }
    })()
    if (!parsed?.success) return null
    const { eventId, category, action } = parsed.data.event
    if (!CATEGORIES.has(category)) return null
    const expected = catalogueId(category, action)
    if (expected === 9999 || expected !== eventId) return null
    return { eventId, category, action }
  }

  function invalid(sequence: number, problem: RecordProblem, line: string): Normalised {
    return { kind: "invalid", sequence, problem, summary: summaryOf(line) }
  }

  function signed(batch: Batch, entry: SignedEntry): Normalised {
    const checked = DeviceAuditRecord.check(entry.record)
    if (!checked.ok) return invalid(entry.sequence, checked.problem, entry.record)
    const { fields } = checked
    if (
      fields.deviceId !== batch.deviceId ||
      fields.agentType !== batch.agentType ||
      fields.sequence !== entry.sequence
    ) {
      return invalid(entry.sequence, "mismatched", entry.record)
    }
    const event = AuditEvent.Event.safeParse(fields.event)
    if (!event.success || !hasCatalogueId(event.data)) return invalid(entry.sequence, "invalid_event", entry.record)
    return {
      kind: "verified",
      sequence: entry.sequence,
      event: event.data,
      record: { hash: checked.hash, prev: fields.prev, key: fields.key, line: checked.line },
    }
  }

  export function normalise(batch: Batch): readonly Normalised[] {
    return batch.events.map((entry) =>
      isLegacy(entry) ? { kind: "unsigned", sequence: entry.sequence, event: entry.event } : signed(batch, entry),
    )
  }
}
