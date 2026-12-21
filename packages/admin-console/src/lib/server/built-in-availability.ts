import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { agentPersonaTable } from "#schema"
import { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"
import { EngineBuiltInAgents } from "./engine-built-in-agents"

export namespace BuiltInAvailability {
  export const KEPT_COPY_MESSAGE = "A custom persona uses this name. Set its availability on that persona's page."

  export function builtInName(raw: string | undefined): string | null {
    const parsed = AgentHarness.AgentName.safeParse(raw)
    return parsed.success && EngineBuiltInAgents.isEngineBuiltIn(parsed.data) ? parsed.data : null
  }

  export async function keptCopyUses(tenantId: string, name: string): Promise<boolean> {
    if (!EngineBuiltInAgents.isReservedName(name)) return false
    const [row] = await db()
      .select({ id: agentPersonaTable.id })
      .from(agentPersonaTable)
      .where(and(eq(agentPersonaTable.tenantId, tenantId), eq(agentPersonaTable.name, name)))
      .limit(1)
    return row !== undefined
  }
}
