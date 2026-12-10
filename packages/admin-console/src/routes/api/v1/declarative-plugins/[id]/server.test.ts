import { describe, it, mock } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  createAccessSimulator,
  adminPrincipal,
  createFakeDb,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"
import { describeItemRouteSemantics } from "#lib/server/item-route-semantics.test-support.ts"
import { describeItemReadSemantics } from "#lib/server/item-read-semantics.test-support.ts"
import { expect } from "bun:test"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualAudit from "#lib/server/audit.ts"
import * as actualPublisher from "#lib/server/config-publisher.ts"

const access = createAccessSimulator()
const HOME_ID = "11111111-0000-4000-8000-000000000001"
const FOREIGN_ID = "99999999-0000-4000-8000-000000000009"

const fake = createFakeDb({
  declarative_plugin: [
    {
      id: HOME_ID,
      tenantId: HOME_TENANT_ID,
      name: "weather",
      manifest: {},
      secretsEnc: JSON.stringify({ apiKey: "plain-secret" }),
      enabled: true,
    },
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
import * as actualValidation from "#lib/server/declarative-plugin-validation.ts"
import * as actualSecretFields from "#lib/server/secret-fields.ts"
mock.module("#lib/server/declarative-plugin-validation.ts", () => ({
  ...actualValidation,
  validateDeclarativePluginIdentity: () => [],
}))
mock.module("#lib/server/secret-fields.ts", () => ({
  ...actualSecretFields,
  readTenantField: async (encrypted: string | null, _tenantId: string, fallback: unknown) =>
    encrypted ? JSON.parse(encrypted) : fallback,
  encryptTenantField: async (value: unknown) => JSON.stringify(value),
}))
mock.module("#db", () => ({
  db: fake.db,
  withTenantDbTransaction: async <T>(_tenantId: string, run: (tx: ReturnType<typeof fake.db>) => Promise<T>) =>
    run(fake.db()),
}))

const route = await import("./+server")

describe("PATCH /api/v1/declarative-plugins/[id] change record", () => {
  it("names the changed fields and masks the secrets", async () => {
    access.signIn(adminPrincipal())
    auditDetails.length = 0
    const response = await route.PATCH(
      routeEvent(
        `http://localhost/api/v1/declarative-plugins/${HOME_ID}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ description: "Changed", secrets: { apiKey: "rotated-secret" } }),
        },
        { id: HOME_ID },
      ) as never,
    )
    expect(response.status).toBe(200)
    expect(auditDetails[0]).toEqual({ change: { v: 1, fields: ["secrets", "description"], masked: ["secrets"] } })
    expect(JSON.stringify(auditDetails[0])).not.toContain("rotated-secret")
  })
})

describeItemRouteSemantics({
  route,
  access,
  homeId: HOME_ID,
  foreignId: FOREIGN_ID,
  collection: "declarative-plugins",
  validPatch: { description: "Updated" },
  invalidPatch: { enabled: "yes" },
})

describeItemReadSemantics({
  route,
  access,
  homeId: HOME_ID,
  foreignId: FOREIGN_ID,
  collection: "declarative-plugins",
  anySignedInReader: true,
  checkItem: (item) => {
    expect(item.secrets).toEqual({ apiKey: "••••••" })
    expect(item.secretsEnc).toBeUndefined()
  },
})
