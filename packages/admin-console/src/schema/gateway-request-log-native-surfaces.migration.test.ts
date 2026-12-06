import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import {
  GATEWAY_REQUEST_LOG_RUNTIME_SOURCE_SURFACES,
  GatewayRequestLogErrorClassSchema,
  GatewayRequestLogOutcomeSchema,
} from "@vindcom/platform-core/enterprise-contracts/gateway-request-log"
import { migrationRequiresPgvector, parseMigrationStatements } from "../../scripts/run-migrations"

const MIGRATION = "0214_gateway_request_log_native_surfaces_and_denials"
const migrationsDir = join((import.meta as ImportMeta & { dir: string }).dir, "../../migrations")
const migrationPath = join(migrationsDir, `${MIGRATION}.sql`)
const rollbackPath = join(migrationsDir, `rollback/${MIGRATION}.down.sql`)
const NEW_SURFACES = [
  "gateway_native_chat",
  "gateway_native_retry",
  "gateway_native_edit",
  "gateway_session_summarize",
] as const

function quotedValues(statement: string): string[] {
  const check = statement.slice(statement.indexOf("ADD CONSTRAINT"))
  return [...check.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]!)
}

describe("migration 0214 gateway request-log native surfaces and denial taxonomy", () => {
  const sql = readFileSync(migrationPath, "utf8")
  const rollback = readFileSync(rollbackPath, "utf8")
  const [surfaces, outcomes, errorClasses, rollup] = parseMigrationStatements(sql)

  it("ships a forward migration and a rollback with four guarded statements each", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
    expect(migrationRequiresPgvector(sql)).toBe(false)
    expect(parseMigrationStatements(sql)).toHaveLength(4)
    expect(parseMigrationStatements(rollback)).toHaveLength(5)
  })

  it("allows exactly the shared contract's runtime surfaces on both tables", () => {
    const legacy = ["gateway_proxy", "integration_key", "admin_console", "agent", "unknown"]
    expect(quotedValues(surfaces!).sort()).toEqual([...GATEWAY_REQUEST_LOG_RUNTIME_SOURCE_SURFACES, ...legacy].sort())
    expect(quotedValues(rollup!).sort()).toEqual([...GATEWAY_REQUEST_LOG_RUNTIME_SOURCE_SURFACES].sort())
  })

  it("allows exactly the shared contract's outcomes and error classes", () => {
    expect(quotedValues(outcomes!).sort()).toEqual([...GatewayRequestLogOutcomeSchema.options].sort())
    expect(quotedValues(errorClasses!).sort()).toEqual([...GatewayRequestLogErrorClassSchema.options].sort())
    expect(outcomes).toContain("'policy_denied'")
    expect(errorClasses).toContain("'entitlement'")
    expect(errorClasses).toContain("'capability'")
    expect(errorClasses).toContain("'content_policy'")
  })

  it("is guarded so it leaves an up-to-date constraint alone", () => {
    for (const statement of parseMigrationStatements(sql)) {
      expect(statement).toMatch(/to_regclass\('public\.gateway_(request_log|usage_rollup)'\) IS NULL/)
      expect(statement).toContain("convalidated")
      expect(statement).toContain("NOT VALID")
      expect(statement).toContain("VALIDATE CONSTRAINT")
    }
    for (const surface of NEW_SURFACES) {
      expect(surfaces).toContain(`LIKE '%''${surface}''%'`)
      expect(rollup).toContain(`LIKE '%''${surface}''%'`)
    }
    expect(outcomes).toContain("LIKE '%''policy_denied''%'")
    expect(errorClasses).toContain("LIKE '%''entitlement''%'")
    expect(errorClasses).toContain("LIKE '%''content_policy''%'")
    expect(sql).not.toMatch(/\b(UPDATE|DELETE)\b/)
  })

  it("rolls back to the 0210 and 0147 allowlists without deleting rows and forgets the migration", () => {
    for (const value of [...NEW_SURFACES, "policy_denied", "entitlement", "capability", "content_policy"]) {
      expect(rollback).not.toContain(`'${value}'`)
    }
    expect(rollback).toContain("NOT VALID")
    expect(rollback).not.toContain("VALIDATE CONSTRAINT")
    expect(rollback).not.toMatch(/DELETE\s+FROM\s+"gateway_(request_log|usage_rollup)"/)
    expect(rollback).toContain(`DELETE FROM "__migrations" WHERE "name" = '${MIGRATION}'`)
  })
})
