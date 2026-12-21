import { and, eq, inArray } from "drizzle-orm"
import { db, type withTenantDbTransaction } from "#db"
import { agentPersonaTable, tenantTable } from "#schema"
import { ImprovementTargeting } from "@vindcom/platform-core/schemas/improvement-targeting"
import { validationError } from "@vindcom/platform-core/http/api-error"
import { EngineBuiltInAgents } from "./engine-built-in-agents"
import { PersonaAvailabilityStore } from "./persona-availability-store"

type Transaction = Parameters<Parameters<typeof withTenantDbTransaction>[1]>[0]

export namespace ImprovementTargetingStore {
  export type Stored = ImprovementTargeting.Stored

  export const PATH = "improvementPolicy"

  export type Recorded = { readonly policy: Stored["policy"] | null; readonly audience: Stored["audience"] | null }

  export function recorded(stored: Stored | null): Recorded {
    return { policy: stored?.policy ?? null, audience: stored?.audience ?? null }
  }

  export function fromRecorded(values: Readonly<Record<string, unknown>>): Record<string, unknown> | null {
    if (values.policy === null || values.policy === undefined) return null
    return values.audience === null || values.audience === undefined
      ? { policy: values.policy }
      : { policy: values.policy, audience: values.audience }
  }

  export async function read(tenantId: string): Promise<Stored | null> {
    const [row] = await db()
      .select({ improvementPolicy: tenantTable.improvementPolicy })
      .from(tenantTable)
      .where(eq(tenantTable.id, tenantId))
      .limit(1)
    const parsed = ImprovementTargeting.Stored.safeParse(row?.improvementPolicy)
    return parsed.success ? parsed.data : null
  }

  async function personaNames(tenantId: string, names: readonly string[]): Promise<ReadonlySet<string>> {
    if (names.length === 0) return new Set()
    const rows = await db()
      .select({ name: agentPersonaTable.name })
      .from(agentPersonaTable)
      .where(and(eq(agentPersonaTable.tenantId, tenantId), inArray(agentPersonaTable.name, [...names])))
    return new Set(rows.map((row) => row.name))
  }

  async function assertKnownAgents(tenantId: string, agents: Stored["policy"]["agents"]): Promise<void> {
    if (agents === "all") return
    const custom = agents.filter((name) => !EngineBuiltInAgents.isEngineBuiltIn(name))
    const known = await personaNames(tenantId, custom)
    const unknown = agents.findIndex((name) => !EngineBuiltInAgents.isEngineBuiltIn(name) && !known.has(name))
    if (unknown >= 0) throw validationError(`${PATH}.policy.agents.${unknown}`, "No agent has this name")
  }

  export async function assertValid(tenantId: string, stored: Stored | null): Promise<void> {
    if (!stored) return
    await PersonaAvailabilityStore.assertInTenant(tenantId, stored.audience, `${PATH}.audience`)
    await assertKnownAgents(tenantId, stored.policy.agents)
  }

  export async function write(tenantId: string, stored: Stored | null): Promise<Stored | null> {
    const [row] = await db()
      .update(tenantTable)
      .set({ improvementPolicy: stored })
      .where(eq(tenantTable.id, tenantId))
      .returning({ improvementPolicy: tenantTable.improvementPolicy })
    if (!row) throw new Error("The tenant row was not found")
    return stored
  }

  export async function renameAgent(tx: Transaction, tenantId: string, from: string, to: string | null): Promise<void> {
    const [row] = await tx
      .select({ improvementPolicy: tenantTable.improvementPolicy })
      .from(tenantTable)
      .where(eq(tenantTable.id, tenantId))
      .limit(1)
    const parsed = ImprovementTargeting.Stored.safeParse(row?.improvementPolicy)
    if (!parsed.success || parsed.data.policy.agents === "all" || !parsed.data.policy.agents.includes(from)) return
    const agents = [...new Set(parsed.data.policy.agents.flatMap((name) => (name === from ? (to ? [to] : []) : [name])))]
    await tx
      .update(tenantTable)
      .set({ improvementPolicy: { ...parsed.data, policy: { ...parsed.data.policy, agents } } })
      .where(eq(tenantTable.id, tenantId))
  }
}
