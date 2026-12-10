import { beforeEach, describe, expect, it, mock } from "bun:test"
import * as actualLicence from "#lib/server/license-features.ts"
import type { AuthContext } from "#lib/server/auth.ts"

type Recorded = { readonly status: number; readonly options: Record<string, unknown> | undefined }

const recorded: Recorded[] = []

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, status: number, options?: Record<string, unknown>) => {
    recorded.push({ status, options })
  },
}))

mock.module("#lib/server/license-features.ts", () => ({
  ...actualLicence,
  getEffectiveLicenseContext: async () => ({}),
  hasLicenseFeature: () => false,
}))

const { observabilityRouteContext } = await import("./observability-route")

const RULE_ID = "a1e70000-0000-4000-8000-000000000001"
const auth: AuthContext = {
  tenantId: "a1000000-0000-4000-8000-000000000001",
  userId: "admin-user",
  email: "admin@example.test",
  roles: ["admin"],
  session: null,
}

function context(method: string) {
  const url = new URL(`https://console.example/api/v1/observability/alerts/${RULE_ID}`)
  return observabilityRouteContext({ request: new Request(url, { method }), url, params: { id: RULE_ID } }, auth)
}

beforeEach(() => {
  recorded.length = 0
})

describe("observabilityRouteContext audit", () => {
  it("records a mutation as a console change that names the changed fields and drops their values", async () => {
    await context("PATCH").audit(200, {
      resource: "alert_rule",
      resourceId: RULE_ID,
      action: "update",
      details: { before: { threshold: 5 }, after: { threshold: 9 }, changed: ["threshold"], ruleName: "latency" },
    })
    expect(recorded).toEqual([
      {
        status: 200,
        options: expect.objectContaining({
          resource: "alert_rule",
          resourceId: RULE_ID,
          action: "update",
          forceLog: true,
          details: { ruleName: "latency", change: { v: 1, fields: ["threshold"], masked: [] } },
        }),
      },
    ])
  })

  it("passes a read straight to the audit log", async () => {
    const entry = { resource: "observability_logs", action: "read", details: { rows: 3 } }
    await context("GET").audit(200, entry)
    expect(recorded).toEqual([{ status: 200, options: entry }])
  })
})
