import type { z } from "zod"
import { sql, type SQL } from "drizzle-orm"
import type { PgTable } from "drizzle-orm/pg-core"
import { db } from "#db"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { requireRole, type AuthContext, type RequiredPermission } from "../auth"
import type { ConsoleChangeRestore } from "@vindcom/platform-core/enterprise-contracts/console-change-restore"

export namespace ConsoleRestore {
  export type Values = ConsoleChangeRestore.Values

  export type Source = ConsoleChangeRestore.Source

  export type Applied = ConsoleChangeRestore.Applied

  export type Input = ConsoleChangeRestore.Input<AuthContext>

  export type Target = ConsoleChangeRestore.Target<AuthContext>

  export const INVALID_MESSAGE = "The recorded values no longer pass validation"

  export function invalid(message: string = INVALID_MESSAGE, details?: Record<string, unknown>): ApiError {
    return new ApiError(409, message, "restore_invalid", details ? { details } : undefined)
  }

  export function parse<T extends z.ZodType>(schema: T, values: unknown): z.infer<T> {
    const parsed = schema.safeParse(values)
    if (!parsed.success) {
      throw invalid(INVALID_MESSAGE, { fields: [...new Set(parsed.error.issues.map((issue) => String(issue.path[0] ?? "")))] })
    }
    return parsed.data
  }

  export function permission(required: RequiredPermission): Target["authorize"] {
    return (request) => requireRole(request, required)
  }

  export function key(resourceKey: string): string {
    if (resourceKey.length === 0) throw new ApiError(409, "This version names no object to restore", "restore_unsupported")
    return resourceKey
  }

  export function pickDefined(values: Values, fields: readonly string[]): Record<string, unknown> {
    return Object.fromEntries(fields.filter((field) => field in values).map((field) => [field, values[field]]))
  }

  export async function lockRows(table: PgTable, where: SQL | undefined): Promise<void> {
    await db().select({ locked: sql<number>`1` }).from(table).where(where).for("update")
  }

  export function staleWrite(): ApiError {
    return new ApiError(409, "The setting changed while it was being restored; review it and try again", "changed_since")
  }
}
