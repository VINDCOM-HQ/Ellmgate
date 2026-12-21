import { mock } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  createAccessSimulator,
  createFakeDb,
} from "#lib/server/route-access.test-fixture.ts"
import { describeItemRouteSemantics } from "#lib/server/item-route-semantics.test-support.ts"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualAudit from "#lib/server/audit.ts"
import * as actualPublisher from "#lib/server/config-publisher.ts"

const access = createAccessSimulator()
const HOME_ID = "11111111-0000-4000-8000-000000000001"
const FOREIGN_ID = "99999999-0000-4000-8000-000000000009"

const fake = createFakeDb({
  agent_persona: [
    {
      id: HOME_ID,
      tenantId: HOME_TENANT_ID,
      name: "helper",
      mode: "primary",
      prompt: "Help",
      enabled: true,
      modelStrategy: null,
      model: null,
      routingRules: [],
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
import * as actualAssistantPersona from "#lib/server/assistant-persona.ts"
mock.module("#lib/server/assistant-persona.ts", () => ({
  ...actualAssistantPersona,
  clearConsoleAssistantPersonaIfMatches: async () => undefined,
}))
mock.module("#db", () => ({ db: fake.db, withTenantDbTransaction: fake.withTenantDbTransaction }))

const route = await import("./+server")

describeItemRouteSemantics({
  route,
  access,
  homeId: HOME_ID,
  foreignId: FOREIGN_ID,
  collection: "personas",
  validPatch: { description: "Updated" },
  invalidPatch: { mode: "bogus" },
  malformedIds: ["not-a-uuid", "1", "../etc"],
})
