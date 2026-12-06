import { withTenantDbTransaction } from "#db"

export type TenantExecutor = Parameters<Parameters<typeof withTenantDbTransaction>[1]>[0]

const PG_UNIQUE_VIOLATION = "23505"

function errorChain(error: unknown): Record<string, unknown>[] {
  const chain: Record<string, unknown>[] = []
  let current: unknown = error
  while (current && typeof current === "object" && chain.length < 8) {
    const record = current as Record<string, unknown>
    chain.push(record)
    current = record.cause
  }
  return chain
}

export function uniqueViolationConstraint(error: unknown): string | null {
  const violation = errorChain(error).find((entry) => entry.code === PG_UNIQUE_VIOLATION)
  if (!violation) return null
  const constraint = violation.constraint_name ?? violation.constraint
  return typeof constraint === "string" ? constraint : ""
}
