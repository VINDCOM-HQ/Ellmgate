import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const migration = readFileSync(join(import.meta.dir, "../../migrations/0172_gateway_budget_reservation.sql"), "utf8")

describe("gateway budget reservation migration", () => {
  it("provides idempotent request reservations and tenant RLS", () => {
    expect(migration).toContain('CREATE TABLE IF NOT EXISTS "gateway_budget_reservation"')
    expect(migration).toContain('"request_id" uuid NOT NULL')
    expect(migration).toContain('CREATE UNIQUE INDEX IF NOT EXISTS "gateway_budget_reservation_request_uniq"')
    expect(migration).toContain('ALTER TABLE "gateway_budget_reservation" ENABLE ROW LEVEL SECURITY')
    expect(migration).toContain('ALTER TABLE "gateway_budget_reservation" FORCE ROW LEVEL SECURITY')
    expect(migration).toContain('"ellmgate_tenant_rls_check"("tenant_id")')
  })

  it("keeps unresolved reservations conservative and snapshots pricing for settlement", () => {
    expect(migration).toContain("'reserved'")
    expect(migration).toContain('"reserved_input_tokens" bigint')
    expect(migration).toContain('"reserved_cost_micro_cents" bigint')
    expect(migration).toContain('"input_usd_per_million" numeric')
    expect(migration).toContain('"actual_cost_micro_cents" bigint')
  })
})
