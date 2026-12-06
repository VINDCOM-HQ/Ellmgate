import { and, eq } from "drizzle-orm"
import { db } from "#db"
import { managedConfigListTable } from "#schema"
import { capInstructionBytes, parseInstructionEntries } from "./managed-instructions-parse"

export { parseInstructionEntries, capInstructionBytes, MAX_INSTRUCTION_BYTES } from "./managed-instructions-parse"

export async function loadTenantSystemInstructions(tenantId: string): Promise<string[]> {
  const [config] = await db()
    .select()
    .from(managedConfigListTable)
    .where(and(eq(managedConfigListTable.tenantId, tenantId), eq(managedConfigListTable.configKey, "instructions")))
    .limit(1)

  if (!config?.entries) return []

  return parseInstructionEntries(config.entries)
}

export async function loadTenantSystemInstructionsForGateway(
  tenantId: string,
): Promise<{ instructions: string[]; totalBytes: number }> {
  const instructions = await loadTenantSystemInstructions(tenantId)
  return capInstructionBytes(instructions)
}
