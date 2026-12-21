import { and, eq, inArray } from "drizzle-orm"
import { db, withTenantDbTransaction } from "#db"
import { departmentTable, personaAvailabilityTable, roleTable, userTable } from "#schema"
import type { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"
import { validationError } from "@vindcom/platform-core/http/api-error"

type Transaction = Parameters<Parameters<typeof withTenantDbTransaction>[1]>[0]
type StoredRow = typeof personaAvailabilityTable.$inferSelect

export namespace PersonaAvailabilityStore {
  export type Availability = AgentHarness.Availability

  const unique = (ids: readonly string[] | undefined): string[] | null =>
    ids === undefined ? null : [...new Set(ids)]

  export function toApi(row: StoredRow | undefined): Availability | undefined {
    if (!row) return undefined
    const entries = [
      ["apps", row.apps],
      ["userIds", row.userIds],
      ["roleIds", row.roleIds],
      ["departmentIds", row.departmentIds],
    ].filter((entry): entry is [string, string[]] => Array.isArray(entry[1]))
    return Object.fromEntries(entries)
  }

  export type Recorded = {
    readonly apps: readonly string[] | null
    readonly userIds: readonly string[] | null
    readonly roleIds: readonly string[] | null
    readonly departmentIds: readonly string[] | null
  }

  export function recorded(availability: Availability | null | undefined): Recorded {
    return {
      apps: availability?.apps ?? null,
      userIds: availability?.userIds ?? null,
      roleIds: availability?.roleIds ?? null,
      departmentIds: availability?.departmentIds ?? null,
    }
  }

  export function fromRecorded(values: Readonly<Record<string, unknown>>): Record<string, unknown> | null {
    const present = Object.entries(values).filter(([, value]) => value !== null && value !== undefined)
    return present.length === 0 ? null : Object.fromEntries(present)
  }

  export async function byName(tenantId: string): Promise<ReadonlyMap<string, Availability>> {
    const rows = await withTenantDbTransaction(tenantId, (tx) =>
      tx.select().from(personaAvailabilityTable).where(eq(personaAvailabilityTable.tenantId, tenantId)),
    )
    return new Map(rows.flatMap((row) => (row.tenantId === tenantId ? [[row.personaName, toApi(row) ?? {}]] : [])))
  }

  async function unknownIds(
    tenantId: string,
    ids: readonly string[] | undefined,
    lookup: (tenantId: string, ids: string[]) => Promise<readonly { readonly id: string }[]>,
  ): Promise<string[]> {
    const wanted = unique(ids) ?? []
    if (wanted.length === 0) return []
    const found = new Set((await lookup(tenantId, wanted)).map((row) => row.id))
    return wanted.filter((id) => !found.has(id))
  }

  const users = (tenantId: string, ids: string[]) =>
    db()
      .select({ id: userTable.id })
      .from(userTable)
      .where(and(eq(userTable.tenantId, tenantId), inArray(userTable.id, ids)))
  const roles = (tenantId: string, ids: string[]) =>
    db()
      .select({ id: roleTable.id })
      .from(roleTable)
      .where(and(eq(roleTable.tenantId, tenantId), inArray(roleTable.id, ids)))
  const departments = (tenantId: string, ids: string[]) =>
    db()
      .select({ id: departmentTable.id })
      .from(departmentTable)
      .where(and(eq(departmentTable.tenantId, tenantId), inArray(departmentTable.id, ids)))

  export async function assertInTenant(
    tenantId: string,
    availability: AgentHarness.Audience | null | undefined,
    path = "availability",
  ): Promise<void> {
    if (!availability) return
    const checks = [
      [`${path}.userIds`, await unknownIds(tenantId, availability.userIds, users)],
      [`${path}.roleIds`, await unknownIds(tenantId, availability.roleIds, roles)],
      [`${path}.departmentIds`, await unknownIds(tenantId, availability.departmentIds, departments)],
    ] as const
    const refused = checks.find(([, unknown]) => unknown.length > 0)
    if (refused) throw validationError(refused[0], "Not found in this organisation")
  }

  export async function write(
    tx: Transaction,
    tenantId: string,
    personaName: string,
    availability: Availability | null,
  ): Promise<Availability | undefined> {
    await tx
      .delete(personaAvailabilityTable)
      .where(and(eq(personaAvailabilityTable.tenantId, tenantId), eq(personaAvailabilityTable.personaName, personaName)))
    if (availability === null) return undefined
    const [row] = await tx
      .insert(personaAvailabilityTable)
      .values({
        tenantId,
        personaName,
        apps: availability.apps === undefined ? null : [...new Set(availability.apps)],
        userIds: unique(availability.userIds),
        roleIds: unique(availability.roleIds),
        departmentIds: unique(availability.departmentIds),
      })
      .returning()
    return toApi(row)
  }

  export async function rename(tx: Transaction, tenantId: string, from: string, to: string): Promise<void> {
    await tx
      .delete(personaAvailabilityTable)
      .where(and(eq(personaAvailabilityTable.tenantId, tenantId), eq(personaAvailabilityTable.personaName, to)))
    await tx
      .update(personaAvailabilityTable)
      .set({ personaName: to })
      .where(and(eq(personaAvailabilityTable.tenantId, tenantId), eq(personaAvailabilityTable.personaName, from)))
  }

  export async function remove(tx: Transaction, tenantId: string, personaName: string): Promise<void> {
    await write(tx, tenantId, personaName, null)
  }
}
