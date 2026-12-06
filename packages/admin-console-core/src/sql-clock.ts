import { sql, type SQL } from "drizzle-orm"
import { now } from "./clock"

export function sqlNow(): SQL<Date> {
  return sql<Date>`${now().toISOString()}::timestamptz`
}
