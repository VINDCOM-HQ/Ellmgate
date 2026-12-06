import type { z } from "zod"
import { MemoryPolicy } from "@vindcom/platform-core/schemas/memory-policy"
import { createMemoryPolicyIfAbsent, loadMemoryPolicy, replaceMemoryPolicy } from "#lib/server/memory-policy-store.ts"
import { safeTableFallback } from "#lib/server/api-utils.ts"
import { logger } from "#lib/server/server-logger.ts"
import { existingSettingsKept, type ConflictStrategy } from "#lib/server/config-pack-apply.ts"

export type MemoryPolicyPackResult = {
  created: number
  updated: number
  skipped: number
  errors: string[]
  notes?: string[]
}

export const MEMORY_POLICY_IMPORT_FAILED_MESSAGE = "The workspace memory policy could not be saved."

function createdOnce(): MemoryPolicyPackResult {
  return { created: 1, updated: 0, skipped: 0, errors: [] }
}

function failed(message: string): MemoryPolicyPackResult {
  return { created: 0, updated: 0, skipped: 0, errors: [message] }
}

function describeIssue(issue: z.core.$ZodIssue): string {
  if (issue.path.length > 0) return issue.path.map(String).join(".")
  if (issue.code === "unrecognized_keys") return `unknown ${issue.keys.join(", ")}`
  return "section"
}

export async function exportPackMemoryPolicy(tenantId: string): Promise<MemoryPolicy.Settings | undefined> {
  const stored = await loadMemoryPolicy(tenantId).catch(safeTableFallback(null))
  return stored?.configured && !stored.invalid ? stored.policy : undefined
}

export async function applyPackMemoryPolicy(
  tenantId: string,
  rawData: unknown,
  strategy: ConflictStrategy,
): Promise<MemoryPolicyPackResult> {
  if (!rawData || typeof rawData !== "object" || Array.isArray(rawData)) {
    return failed("Expected an object")
  }
  const parsed = MemoryPolicy.Import.safeParse(rawData)
  if (!parsed.success) {
    return failed(`Invalid workspace memory policy: ${parsed.error.issues.map(describeIssue).join(", ")}`)
  }
  try {
    if (strategy === "skip") {
      return (await createMemoryPolicyIfAbsent(tenantId, parsed.data)) ? createdOnce() : existingSettingsKept()
    }
    const change = await replaceMemoryPolicy(tenantId, parsed.data)
    return change.created
      ? { created: 1, updated: 0, skipped: 0, errors: [] }
      : { created: 0, updated: 1, skipped: 0, errors: [] }
  } catch {
    logger.error("config pack workspace memory policy import failed", { tenantId })
    return failed(MEMORY_POLICY_IMPORT_FAILED_MESSAGE)
  }
}
