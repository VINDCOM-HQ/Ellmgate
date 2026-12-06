import { and, asc, eq } from "drizzle-orm"
import { withTenantDbTransaction } from "#db"
import { agentsMdTemplateTable } from "#schema"
import { AgentsMd } from "@vindcom/platform-core/schemas/agents-md"
import { sha256Hex } from "#lib/server/agents-md/content.ts"
import type { TenantExecutor } from "#lib/server/agents-md/db-errors.ts"

export const CONFIG_PACK_ACTOR = "config-pack"

export type AgentsMdPackApplyResult = {
  created: number
  updated: number
  skipped: number
  errors: string[]
  notes?: string[]
}

export async function exportPackAgentsMdTemplates(tenantId: string): Promise<AgentsMd.PackEntry[]> {
  return withTenantDbTransaction(tenantId, (tx) =>
    tx
      .select({
        name: agentsMdTemplateTable.name,
        description: agentsMdTemplateTable.description,
        content: agentsMdTemplateTable.content,
        isDefault: agentsMdTemplateTable.isDefault,
      })
      .from(agentsMdTemplateTable)
      .where(eq(agentsMdTemplateTable.tenantId, tenantId))
      .orderBy(asc(agentsMdTemplateTable.name)),
  )
}

function parseEntries(rawData: unknown): { entries: AgentsMd.PackEntry[]; errors: string[] } {
  if (!Array.isArray(rawData)) return { entries: [], errors: ["Expected an array"] }
  return rawData.reduce<{ entries: AgentsMd.PackEntry[]; errors: string[] }>(
    (acc, item, index) => {
      const parsed = AgentsMd.PackEntry.safeParse(item)
      if (parsed.success) return { entries: [...acc.entries, parsed.data], errors: acc.errors }
      const message = parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ")
      return { entries: acc.entries, errors: [...acc.errors, `Item ${index}: ${message}`] }
    },
    { entries: [], errors: [] },
  )
}

async function hasDefault(tx: TenantExecutor, tenantId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: agentsMdTemplateTable.id })
    .from(agentsMdTemplateTable)
    .where(and(eq(agentsMdTemplateTable.tenantId, tenantId), eq(agentsMdTemplateTable.isDefault, true)))
    .limit(1)
  return row !== undefined
}

async function markDefault(tx: TenantExecutor, tenantId: string, id: string): Promise<void> {
  await tx
    .update(agentsMdTemplateTable)
    .set({ isDefault: true, updatedAt: new Date() })
    .where(and(eq(agentsMdTemplateTable.tenantId, tenantId), eq(agentsMdTemplateTable.id, id)))
}

type EntryOutcome = "created" | "updated" | "skipped"

async function applyEntry(
  tx: TenantExecutor,
  tenantId: string,
  entry: AgentsMd.PackEntry,
  strategy: "skip" | "overwrite",
): Promise<{ outcome: EntryOutcome; id: string }> {
  const [existing] = await tx
    .select({ id: agentsMdTemplateTable.id })
    .from(agentsMdTemplateTable)
    .where(and(eq(agentsMdTemplateTable.tenantId, tenantId), eq(agentsMdTemplateTable.name, entry.name)))
    .limit(1)
  if (existing && strategy === "skip") return { outcome: "skipped", id: existing.id }
  if (existing) {
    await tx
      .update(agentsMdTemplateTable)
      .set({
        description: entry.description,
        content: entry.content,
        contentSha256: sha256Hex(entry.content),
        updatedBy: CONFIG_PACK_ACTOR,
        updatedAt: new Date(),
      })
      .where(and(eq(agentsMdTemplateTable.tenantId, tenantId), eq(agentsMdTemplateTable.id, existing.id)))
    return { outcome: "updated", id: existing.id }
  }
  const [created] = await tx
    .insert(agentsMdTemplateTable)
    .values({
      tenantId,
      name: entry.name,
      description: entry.description,
      content: entry.content,
      contentSha256: sha256Hex(entry.content),
      isDefault: false,
      createdBy: CONFIG_PACK_ACTOR,
      updatedBy: CONFIG_PACK_ACTOR,
    })
    .returning({ id: agentsMdTemplateTable.id })
  if (!created) throw new Error("AGENTS.md template was not created")
  return { outcome: "created", id: created.id }
}

export async function applyPackAgentsMdTemplates(
  tenantId: string,
  rawData: unknown,
  strategy: "skip" | "overwrite",
): Promise<AgentsMdPackApplyResult> {
  const { entries, errors } = parseEntries(rawData)
  if (entries.length === 0) return { created: 0, updated: 0, skipped: 0, errors }
  try {
    return await withTenantDbTransaction(tenantId, async (tx) => {
      const counts = { created: 0, updated: 0, skipped: 0 }
      const notes: string[] = []
      for (const entry of entries) {
        const { outcome, id } = await applyEntry(tx, tenantId, entry, strategy)
        counts[outcome] += 1
        if (!entry.isDefault || outcome === "skipped") continue
        if (await hasDefault(tx, tenantId)) {
          notes.push(`"${entry.name}" was not made the default because a default AGENTS.md template already exists`)
        } else {
          await markDefault(tx, tenantId, id)
        }
      }
      return { ...counts, errors, ...(notes.length > 0 ? { notes } : {}) }
    })
  } catch (e) {
    return { created: 0, updated: 0, skipped: 0, errors: [...errors, e instanceof Error ? e.message : "unknown error"] }
  }
}
