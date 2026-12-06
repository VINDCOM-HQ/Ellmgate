const UNIQUE_VIOLATION = "23505"
const DEADLOCK_DETECTED = "40P01"
const SQLSTATE = /^[0-9A-Z]{5}$/

export type UniqueViolation = { readonly constraint: string | null }

export function uniqueViolation(error: unknown): UniqueViolation | null {
  let current: unknown = error
  for (let depth = 0; depth < 5 && current; depth += 1) {
    const candidate = current as { code?: unknown; constraint_name?: unknown; constraint?: unknown }
    if (candidate.code === UNIQUE_VIOLATION) {
      const name = candidate.constraint_name ?? candidate.constraint
      return { constraint: typeof name === "string" ? name : null }
    }
    current = (current as { cause?: unknown }).cause
  }
  return null
}

export function postgresCode(error: unknown): string | null {
  let current: unknown = error
  for (let depth = 0; depth < 5 && current; depth += 1) {
    const code = (current as { code?: unknown }).code
    if (typeof code === "string" && SQLSTATE.test(code)) return code
    current = (current as { cause?: unknown }).cause
  }
  return null
}

export function isDeadlock(error: unknown): boolean {
  return postgresCode(error) === DEADLOCK_DETECTED
}
