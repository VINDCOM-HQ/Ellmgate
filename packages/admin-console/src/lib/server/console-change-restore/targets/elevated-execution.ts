import { and, eq } from "drizzle-orm"
import { ElevatedExecution } from "@vindcom/platform-core/schemas/elevated-execution"
import { db } from "#db"
import { elevatedExecutionEntryTable } from "#schema"
import { resolveActorUserId } from "../../actor-user"
import { storedValues } from "../../elevated-execution/entries"
import { publishElevatedExecutionChange } from "../../elevated-execution/http"
import { assertTargetsInTenant, normalisedInput } from "../../elevated-execution/targets"
import { ConsoleRestore } from "../target"

const ENTRY_FIELDS = ["mode", "people", "devices", "requireHardwareKey", "expiresAt", "enabled"] as const

type EntryRow = typeof elevatedExecutionEntryTable.$inferSelect

function ownedBy(id: string, tenantId: string) {
  return and(eq(elevatedExecutionEntryTable.id, id), eq(elevatedExecutionEntryTable.tenantId, tenantId))
}

function isoOf(value: Date | null): string | null {
  return value === null ? null : value.toISOString()
}

function inputOf(row: EntryRow, values: ConsoleRestore.Values): unknown {
  return {
    mode: row.mode,
    people: row.people,
    devices: row.devices,
    requireHardwareKey: row.requireHardwareKey,
    expiresAt: isoOf(row.expiresAt),
    enabled: row.enabled,
    ...ConsoleRestore.pickDefined(values, ENTRY_FIELDS),
    note: row.note,
  }
}

async function lockedEntry(tenantId: string, id: string): Promise<EntryRow | null> {
  const [row] = await db().select().from(elevatedExecutionEntryTable).where(ownedBy(id, tenantId)).for("update")
  return row ?? null
}

const elevatedExecutionEntry: ConsoleRestore.Target = {
  resource: "elevated_execution_entry",
  authorize: ConsoleRestore.permission("manage_security"),
  fields: ENTRY_FIELDS,
  secretFields: [],
  recreate: false,
  current: async (tenantId, resourceKey) => lockedEntry(tenantId, ConsoleRestore.key(resourceKey)),
  apply: async ({ actor, resourceKey, values }) => {
    const before = await lockedEntry(actor.tenantId, ConsoleRestore.key(resourceKey))
    if (!before) throw ConsoleRestore.staleWrite()
    const input = normalisedInput(ConsoleRestore.parse(ElevatedExecution.EntryInput, inputOf(before, values)))
    await assertTargetsInTenant(actor.tenantId, input)
    const actorId = await resolveActorUserId(actor)
    const [after] = await db()
      .update(elevatedExecutionEntryTable)
      .set({ ...storedValues(input), updatedBy: actorId, updatedAt: new Date() })
      .where(ownedBy(before.id, actor.tenantId))
      .returning()
    if (!after) throw ConsoleRestore.staleWrite()
    return { before, after, details: { entryId: after.id, mode: after.mode } }
  },
  publish: async (tenantId) => {
    publishElevatedExecutionChange(tenantId)
  },
}

export const elevatedExecutionRestoreTargets: readonly ConsoleRestore.Target[] = [elevatedExecutionEntry]
