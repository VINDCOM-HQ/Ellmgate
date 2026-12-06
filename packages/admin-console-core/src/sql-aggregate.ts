import { sql, type AnyColumn, type SQL } from "drizzle-orm"

export function toSafeNumber(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0
  if (typeof value === "bigint") return Number(value)
  if (typeof value === "string" && value.length > 0) {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : 0
  }
  return 0
}

export function sumAsBigint(column: AnyColumn | SQL): SQL<number> {
  return sql<number>`COALESCE(SUM(${column}), 0)::bigint`.mapWith(toSafeNumber)
}

export function escapeIlikePattern(raw: string): string {
  return raw.replace(/[%_\\]/g, (char) => `\\${char}`)
}
