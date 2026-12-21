import { eq } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { personaAvailabilityTable } from "#schema"
import type { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"

export namespace PersonaAvailability {
  export type Row = {
    readonly tenantId: string
    readonly personaName: string
    readonly apps: readonly AgentHarness.ClientApp[] | null
    readonly userIds: readonly string[] | null
    readonly roleIds: readonly string[] | null
    readonly departmentIds: readonly string[] | null
  }

  export type Caller = {
    readonly tenantId: string
    readonly userId: string | null
    readonly roleIds: readonly string[]
    readonly departmentIds: readonly string[]
  }

  export type Audience = {
    readonly userIds?: readonly string[] | null
    readonly roleIds?: readonly string[] | null
    readonly departmentIds?: readonly string[] | null
  }

  export type Allowed = {
    readonly allows: (name: string) => boolean
    readonly apps: (name: string) => AgentHarness.ClientApp[] | undefined
    readonly targeted: (name: string) => boolean
  }

  const listed = (ids: readonly string[] | null | undefined): readonly string[] => ids ?? []

  const anyIn = (ids: readonly string[] | null | undefined, held: readonly string[]): boolean =>
    listed(ids).some((id) => held.includes(id))

  export function audienceAllows(audience: Audience | undefined, caller: Caller): boolean {
    if (!audience) return true
    const restricted = [audience.userIds, audience.roleIds, audience.departmentIds].some(
      (ids) => listed(ids).length > 0,
    )
    if (!restricted) return true
    return (
      (caller.userId !== null && listed(audience.userIds).includes(caller.userId)) ||
      anyIn(audience.roleIds, caller.roleIds) ||
      anyIn(audience.departmentIds, caller.departmentIds)
    )
  }

  export function allowedFor(rows: readonly Row[], caller: Caller): Allowed {
    const own = new Map(
      rows.filter((row) => row.tenantId === caller.tenantId).map((row) => [row.personaName, row] as const),
    )
    return {
      allows: (name) => audienceAllows(own.get(name), caller),
      apps: (name) => {
        const apps = own.get(name)?.apps
        return apps === null || apps === undefined ? undefined : [...apps]
      },
      targeted: (name) => own.has(name),
    }
  }

  export function etagPart(caller: Caller): string {
    const sorted = (ids: readonly string[]) => [...new Set(ids)].sort().join(",")
    return `audience:${caller.userId ?? ""};roles:${sorted(caller.roleIds)};departments:${sorted(caller.departmentIds)}`
  }

  export async function load(tenantId: string): Promise<Row[]> {
    return withTenantDbTransaction(tenantId, (tx) =>
      tx.select().from(personaAvailabilityTable).where(eq(personaAvailabilityTable.tenantId, tenantId)),
    )
  }
}
