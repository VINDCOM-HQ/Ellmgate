import { ApiError } from "@vindcom/platform-core/http/api-error"
import { isUniqueViolation } from "../skill-name-conflict"
import { ConsoleRestore } from "./target"

type Values = ConsoleRestore.Values

export function nullsOf(values: Values, nullable: readonly string[]): Record<string, null> {
  return Object.fromEntries(nullable.filter((field) => field in values && values[field] === null).map((field) => [field, null]))
}

export function withoutNulls(values: Values, nullable: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).filter(([field, value]) => !(nullable.includes(field) && value === null)))
}

const REFUSED_STATUSES = new Set([400, 404, 409, 422])

function refusedBy(error: ApiError | null): ApiError {
  if (error === null) return ConsoleRestore.invalid("Another object already uses this name")
  if (error.code === "restore_invalid" || error.code === "changed_since") return error
  return REFUSED_STATUSES.has(error.status) ? ConsoleRestore.invalid(error.message) : error
}

export async function revalidated<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (error) {
    if (error instanceof ApiError) throw refusedBy(error)
    if (isUniqueViolation(error)) throw refusedBy(null)
    throw error
  }
}
