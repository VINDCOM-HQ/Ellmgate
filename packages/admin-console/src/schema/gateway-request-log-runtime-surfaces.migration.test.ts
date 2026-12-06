import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { migrationRequiresPgvector, parseMigrationStatements } from "../../scripts/run-migrations"

const migrationsDir = join((import.meta as ImportMeta & { dir: string }).dir, "../../migrations")
const migrationPath = join(migrationsDir, "0210_gateway_request_log_runtime_surfaces.sql")
const rollbackPath = join(migrationsDir, "rollback/0210_gateway_request_log_runtime_surfaces.down.sql")
const SURFACES_INTRODUCED_BY_0210 = [
  "gateway_chat",
  "gateway_chat_stream",
  "gateway_responses",
  "gateway_responses_stream",
  "gateway_embeddings",
] as const

describe("gateway request-log runtime surfaces migration", () => {
  const sql = readFileSync(migrationPath, "utf8")
  const rollback = readFileSync(rollbackPath, "utf8")

  it("ships a forward migration and a rollback", () => {
    expect(existsSync(migrationPath)).toBe(true)
    expect(existsSync(rollbackPath)).toBe(true)
    expect(migrationRequiresPgvector(sql)).toBe(false)
  })

  it("allows the five Gateway runtime surfaces that existed when it shipped on both tables", () => {
    const [requestLog, rollup] = parseMigrationStatements(sql)
    expect(requestLog).not.toContain("gateway_native_chat")
    for (const surface of SURFACES_INTRODUCED_BY_0210) {
      expect(requestLog).toContain(`'${surface}'`)
      expect(rollup).toContain(`'${surface}'`)
    }
    expect(requestLog).toContain('"gateway_request_log_source_surface_check"')
    expect(rollup).toContain('"gateway_usage_rollup_source_surface_check"')
  })

  it("is guarded so it leaves an up-to-date constraint alone", () => {
    for (const statement of parseMigrationStatements(sql)) {
      expect(statement).toMatch(/to_regclass\('public\.gateway_(request_log|usage_rollup)'\) IS NULL/)
      expect(statement).toContain("convalidated")
      expect(statement).toContain("LIKE '%''gateway_responses_stream''%'")
      expect(statement).toContain("NOT VALID")
      expect(statement).toContain("VALIDATE CONSTRAINT")
    }
    expect(sql).not.toMatch(/\b(UPDATE|DELETE)\b/)
  })

  it("does not backfill or relabel historical rows", () => {
    expect(sql).not.toMatch(/UPDATE\s+"?gateway_request_log/i)
    expect(sql).not.toMatch(/UPDATE\s+"?gateway_usage_rollup/i)
  })

  it("rolls back to the previous allowlists without deleting rows and forgets the migration", () => {
    expect(rollback).not.toContain("gateway_responses_stream")
    expect(rollback).toContain("NOT VALID")
    expect(rollback).not.toMatch(/DELETE\s+FROM\s+"gateway_(request_log|usage_rollup)"/)
    expect(rollback).toContain(`DELETE FROM "__migrations" WHERE "name" = '0210_gateway_request_log_runtime_surfaces'`)
  })
})
