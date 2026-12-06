import { mock } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  createAccessSimulator,
  createFakeDb,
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
mock.module("#lib/server/audit.ts", () => ({ ...actualAudit, auditLog: async () => undefined }))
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
}))
mock.module("#db", () => ({
  db: fake.db,
  withTenantDbTransaction: async <T>(_tenantId: string, run: (tx: ReturnType<typeof fake.db>) => Promise<T>) =>
    run(fake.db()),
}))

const route = await import("./+server")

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
