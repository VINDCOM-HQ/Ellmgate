import { buildLimitSubject } from "#lib/server/token-limit-evaluator.ts"

export async function callerDepartmentIds(
  tenantId: string,
  userId: string | null | undefined,
  now: Date = new Date(),
): Promise<string[]> {
  if (!userId) return []
  const subject = await buildLimitSubject(tenantId, userId, [], now)
  return [...(subject.departmentLineageIds ?? [])]
}
