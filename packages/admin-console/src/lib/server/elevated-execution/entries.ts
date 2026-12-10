import { eq } from "drizzle-orm"
import { ElevatedExecution } from "@vindcom/platform-core/schemas/elevated-execution"
import { withTenantDbTransaction } from "#db"
import { elevatedExecutionEntryTable } from "#schema"

export type EntryRow = typeof elevatedExecutionEntryTable.$inferSelect

export type EntryView = ElevatedExecution.Entry & {
  readonly createdAt: string
  readonly updatedAt: string
  readonly createdBy: string | null
  readonly updatedBy: string | null
  readonly appliesOnEveryDevice: boolean
}

const UNREADABLE_PEOPLE: ElevatedExecution.People = { kind: "anyone" }
const UNREADABLE_DEVICES: ElevatedExecution.Devices = { kind: "any" }

function isoOf(value: Date | string | null | undefined): string | null {
  if (value === null || value === undefined) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

export function entryOf(row: EntryRow): ElevatedExecution.Entry {
  const people = ElevatedExecution.People.safeParse(row.people)
  const devices = ElevatedExecution.Devices.safeParse(row.devices)
  const mode = ElevatedExecution.Mode.safeParse(row.mode)
  const readable = people.success && devices.success && mode.success
  return {
    id: row.id,
    mode: readable ? mode.data : "refuse",
    people: people.success && readable ? people.data : UNREADABLE_PEOPLE,
    devices: devices.success && readable ? devices.data : UNREADABLE_DEVICES,
    requireHardwareKey: readable ? row.requireHardwareKey : false,
    expiresAt: readable ? isoOf(row.expiresAt) : null,
    note: row.note,
    enabled: readable ? row.enabled : true,
  }
}

export function entryView(row: EntryRow): EntryView {
  const entry = entryOf(row)
  return {
    ...entry,
    createdAt: isoOf(row.createdAt) ?? "",
    updatedAt: isoOf(row.updatedAt) ?? "",
    createdBy: row.createdBy,
    updatedBy: row.updatedBy,
    appliesOnEveryDevice: ElevatedExecution.appliesOnEveryDevice(entry),
  }
}

export async function loadEntryRows(tenantId: string): Promise<EntryRow[]> {
  return withTenantDbTransaction(tenantId, (tx) =>
    tx.select().from(elevatedExecutionEntryTable).where(eq(elevatedExecutionEntryTable.tenantId, tenantId)),
  )
}

export async function loadEntries(tenantId: string): Promise<ElevatedExecution.Entry[]> {
  return (await loadEntryRows(tenantId)).map(entryOf)
}

export function storedValues(input: ElevatedExecution.EntryInput) {
  return {
    mode: input.mode,
    people: input.people,
    devices: input.devices,
    requireHardwareKey: input.requireHardwareKey,
    expiresAt: input.expiresAt === null ? null : new Date(input.expiresAt),
    note: input.note,
    enabled: input.enabled,
  }
}
