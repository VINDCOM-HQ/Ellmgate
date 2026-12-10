import { describe, expect, it, mock } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  createAccessSimulator,
  adminPrincipal,
  createFakeDb,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"
import { describeItemRouteSemantics } from "#lib/server/item-route-semantics.test-support.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualAudit from "#lib/server/audit.ts"
import * as actualPublisher from "#lib/server/config-publisher.ts"

const access = createAccessSimulator()
const HOME_ID = "11111111-0000-4000-8000-000000000001"
const FOREIGN_ID = "99999999-0000-4000-8000-000000000009"

const fake = createFakeDb({
  managed_command: [
    { id: HOME_ID, tenantId: HOME_TENANT_ID, name: "deploy", template: "Deploy now", subtask: false },
    { id: FOREIGN_ID, tenantId: FOREIGN_TENANT_ID, name: "foreign" },
  ],
})

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))
const auditDetails: Array<Record<string, unknown> | undefined> = []
mock.module("#lib/server/audit.ts", () => ({
  ...actualAudit,
  auditLog: async (
    _auth: unknown,
    _request: Request,
    _status: number,
    options?: { details?: Record<string, unknown> },
  ) => {
    auditDetails.push(options?.details)
  },
}))
mock.module("#lib/server/config-publisher.ts", () => ({
  ...actualPublisher,
  ConfigPublisher: { ...actualPublisher.ConfigPublisher, publishConfigChanged: () => undefined },
}))

mock.module("#db", () => ({ db: fake.db }))

const route = await import("./+server")

describe("PATCH /api/v1/commands/[id] change record", () => {
  it("names the changed fields without their values", async () => {
    access.signIn(adminPrincipal())
    auditDetails.length = 0
    const response = await route.PATCH(
      routeEvent(
        `http://localhost/api/v1/commands/${HOME_ID}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ template: "Roll back" }),
        },
        { id: HOME_ID },
      ) as never,
    )
    expect(response.status).toBe(200)
    expect(auditDetails[0]).toEqual({ change: { v: 1, fields: ["template"], masked: [] } })
    expect(JSON.stringify(auditDetails[0])).not.toContain("Roll back")
  })
})

describeItemRouteSemantics({
  route,
  access,
  homeId: HOME_ID,
  foreignId: FOREIGN_ID,
  collection: "commands",
  validPatch: { description: "Ship it" },
  invalidPatch: { subtask: "yes" },
})
