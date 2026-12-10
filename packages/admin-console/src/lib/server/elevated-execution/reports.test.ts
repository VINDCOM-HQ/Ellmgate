import { describe, expect, it, mock } from "bun:test"
import { FOREIGN_TENANT_ID, HOME_TENANT_ID, createFakeDb } from "#lib/server/route-access.test-fixture.ts"

const ACTIVATION = "d1000000-0000-4000-8000-0000000000a1"

const fake = createFakeDb({
  audit_trail: [
    {
      id: "aa000000-0000-4000-8000-000000000001",
      tenantId: HOME_TENANT_ID,
      action: "agent.tool_call.elevated_refused",
      actorEmail: "operator@corp.example",
      createdAt: new Date("2026-12-09T10:00:00.000Z"),
      details: {
        agentType: "tui",
        enrollment: `activation:${ACTIVATION}`,
        eventDetails: { sessionId: "ses_1", toolName: "bash", class: "elevated_execution" },
      },
    },
    {
      id: "aa000000-0000-4000-8000-000000000002",
      tenantId: HOME_TENANT_ID,
      action: "agent.tool_call.elevated_refused",
      actorEmail: null,
      createdAt: new Date("2026-12-09T09:00:00.000Z"),
      details: { enrollment: "user-key:0000", eventDetails: "not an object" },
    },
    {
      id: "aa000000-0000-4000-8000-000000000009",
      tenantId: FOREIGN_TENANT_ID,
      action: "agent.tool_call.elevated_refused",
      actorEmail: "foreign@other.example",
      createdAt: new Date("2026-12-09T10:00:00.000Z"),
      details: {},
    },
  ],
  enrollment_activation: [{ id: ACTIVATION, tenantId: HOME_TENANT_ID, hostname: "build-01" }],
})

mock.module("#db", () => ({ db: fake.db, withTenantDbTransaction: fake.withTenantDbTransaction }))

const { listRecentRefusals, listElevatedReports } = await import("./reports")

describe("listRecentRefusals", () => {
  it("lists only the tenant's elevated refusals with the person, tool and enrolled device", async () => {
    const refusals = await listRecentRefusals(HOME_TENANT_ID, new Date("2026-12-09T12:00:00.000Z"))
    expect(refusals).toEqual([
      {
        id: "aa000000-0000-4000-8000-000000000001",
        at: "2026-12-09T10:00:00.000Z",
        userEmail: "operator@corp.example",
        toolName: "bash",
        agentType: "tui",
        activationId: ACTIVATION,
        deviceHostname: "build-01",
      },
      {
        id: "aa000000-0000-4000-8000-000000000002",
        at: "2026-12-09T09:00:00.000Z",
        userEmail: null,
        toolName: null,
        agentType: null,
        activationId: null,
        deviceHostname: null,
      },
    ])
  })

  it("lists no device reports when no registration reported elevated", async () => {
    expect(await listElevatedReports(HOME_TENANT_ID)).toEqual([])
  })
})
