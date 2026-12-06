import { and, eq, sql } from "drizzle-orm"
import { db } from "#db"
import { managedSkillTable } from "#schema"
import { apiErrorResponse } from "#lib/server/api-utils.ts"

const PG_UNIQUE_VIOLATION = "23505"

export async function skillNameTaken(tenantId: string, name: string, exceptId?: string): Promise<boolean> {
  const rows = await db()
    .select({ id: managedSkillTable.id })
    .from(managedSkillTable)
    .where(and(eq(managedSkillTable.tenantId, tenantId), sql`lower(${managedSkillTable.name}) = lower(${name})`))
  return rows.some((row) => row.id !== exceptId)
}

export function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error
  while (current && typeof current === "object") {
    if ((current as { code?: unknown }).code === PG_UNIQUE_VIOLATION) return true
    current = (current as { cause?: unknown }).cause
  }
  return false
}

export function skillNameConflictResponse(): Response {
  return apiErrorResponse({
    status: 409,
    message: "A skill with this name already exists (names are compared ignoring case)",
  })
}
