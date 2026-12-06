import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  createAccessSimulator,
  createFakeDb,
  principal,
} from "#lib/server/route-access.test-fixture.ts"

const HOME_USER_ID = "b1000000-0000-4000-8000-0000000000c2"

const access = createAccessSimulator()

const tenantRow = (id: string) => ({
  id,
  name: id === HOME_TENANT_ID ? "Home" : "Foreign",
  slug: id,
  entraDirectoryId: id,
  idpDirectoryId: id,
  enabled: true,
  configTtlHours: 72,
  consoleIdleTimeoutMinutes: 30,
  consoleAbsoluteTimeoutHours: 12,
  agentIdleTimeoutMinutes: 30,
  agentAbsoluteTimeoutHours: 12,
  defaultPersonaName: null,
  consoleAssistantPersonaName: null,
  disabledNativeAgents: [],
  createdAt: new Date("2026-11-01T00:00:00Z"),
  updatedAt: new Date("2026-11-02T00:00:00Z"),
})

const fake = createFakeDb({
  tenant: [tenantRow(HOME_TENANT_ID), tenantRow(FOREIGN_TENANT_ID)],
  role: [],
  user: [],
})

const gate: { refusal: Response | null; purposes: string[] } = { refusal: null, purposes: [] }
const built: { tenantIds: string[]; hostnames: (string | undefined)[] } = { tenantIds: [], hostnames: [] }

mock.module("#db", () => ({ db: fake.db }))

import * as actualAuth from "#lib/server/auth.ts"
mock.module("#lib/server/auth.ts", () => ({ ...actualAuth, requireAuth: access.requireAuth }))
mock.module("#lib/server/enrollment/definitive-refusal.ts", () => ({
  requireAgentAuth: (request: Request) => access.requireAuth(request),
}))
mock.module("#lib/server/enrollment/request-gate.ts", () => ({
  enrollmentGate: async (_request: Request, purpose: string) => {
    gate.purposes.push(purpose)
    return gate.refusal ? { kind: "respond", response: gate.refusal } : { kind: "continue", responseHeaders: {} }
  },
}))
mock.module("#lib/server/agent-session-assurance.ts", () => ({
  AgentSessionAssurance: {
    LOCAL_ISSUER: "local",
    issuerOf: () => null,
    observe: () => "unknown",
    context: () => ({}),
    recordObservation: async () => {},
    readForAgents: async () => "unknown",
  },
}))
mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => ({ licensed: true, features: {}, featureAccess: {} }),
  hasLicenseFeature: () => false,
}))
mock.module("#lib/server/subject-role-resolution.ts", () => ({ matchRolesForTenantSubject: async () => [] }))
mock.module("#lib/server/agent-caller.ts", () => ({
  findAgentCallerUser: async () => undefined,
  provisionAgentCaller: async (tenantId: string) => ({
    id: HOME_USER_ID,
    tenantId,
    idpUserId: "subject-home",
    entraObjectId: "subject-home",
    email: "member@corp.example",
    displayName: "Member",
    enabled: true,
  }),
}))
mock.module("#lib/server/interactive-sign-in.ts", () => ({
  bearerOf: () => "",
  guestFromToken: () => false,
  recordInteractiveSignIn: async () => {},
}))
mock.module("#lib/server/agents-md/resolve.ts", () => ({ resolveEffectiveAgentsMd: async () => null }))
mock.module("#lib/server/agents-md/caller.ts", () => ({
  resolveAgentsMdForCaller: async () => null,
  resolveAgentsMdForCallerGroups: async () => null,
}))
mock.module("#lib/server/config-signing-keys.ts", () => ({
  loadActivePublicKey: async () => undefined,
  signAgentConfigResponse: async () => "signed",
}))

import * as actualBuilder from "#lib/server/agent-config/managed-config-builder.ts"
mock.module("#lib/server/agent-config/managed-config-builder.ts", () => ({
  ...actualBuilder,
  computeAgentConfigEtag: async (tenantId: string) => `"etag-${tenantId}"`,
  buildManagedConfig: async (caller: { tenant: { id: string }; hostname: string | undefined }) => {
    built.tenantIds.push(caller.tenant.id)
    built.hostnames.push(caller.hostname)
    return { body: { formatVersion: 2, version: caller.tenant.id }, etag: `"etag-${caller.tenant.id}"` }
  },
}))

const bootstrap = await import("./bootstrap/+server")
const config = await import("./config/+server")
const { requiresCsrfCheck } = await import("#lib/server/request-path.ts")

function event(path: string, method = "GET") {
  const request = new Request(`http://localhost${path}`, { method, headers: { Authorization: "Bearer test" } })
  return { request, url: new URL(request.url) } as never
}

const ROUTES = [
  ["POST bootstrap", "/api/v1/device/bootstrap", () => bootstrap.POST],
  ["GET config", "/api/v1/device/config", () => config.GET],
] as const

describe("agent bootstrap and config route security", () => {
  beforeEach(() => {
    access.signIn(principal({ tenantId: HOME_TENANT_ID, userId: "subject-home" }))
    gate.refusal = null
    gate.purposes = []
    built.tenantIds.length = 0
    built.hostnames.length = 0
  })

  for (const [name, path, handler] of ROUTES) {
    it(`${name} returns 401 when unauthenticated`, async () => {
      access.signOut()
      expect((await handler()(event(path))).status).toBe(401)
      expect(built.tenantIds).toEqual([])
    })

    it(`${name} returns the enrolment gate's 403 and builds nothing`, async () => {
      gate.refusal = Response.json({ code: "enrollment_revoked" }, { status: 403 })
      expect((await handler()(event(path))).status).toBe(403)
      expect(built.tenantIds).toEqual([])
    })

    it(`${name} answers one method and keeps the CSRF gate for cookie sessions`, () => {
      const isBootstrap = path.endsWith("bootstrap")
      const module = isBootstrap ? bootstrap : config
      expect(requiresCsrfCheck(path, isBootstrap ? "POST" : "GET")).toBe(isBootstrap)
      const absent = isBootstrap ? ["GET", "HEAD", "PUT", "PATCH", "DELETE"] : ["POST", "PUT", "PATCH", "DELETE"]
      for (const method of absent) expect(module).not.toHaveProperty(method)
    })

    it(`${name} serves only the caller's own tenant whatever the query says (IDOR)`, async () => {
      const response = await handler()(event(`${path}?tenantId=${FOREIGN_TENANT_ID}&tenant=${FOREIGN_TENANT_ID}`))
      expect(response.status).toBe(200)
      expect(built.tenantIds).toEqual([HOME_TENANT_ID])
      expect(await response.text()).not.toContain(FOREIGN_TENANT_ID)
    })

    it(`${name} validates the hostname parameter`, async () => {
      for (const bad of ["bad host", "../../etc", "a".repeat(254), "x;rm"]) {
        expect((await handler()(event(`${path}?hostname=${encodeURIComponent(bad)}`))).status).toBe(400)
      }
      expect((await handler()(event(`${path}?hostname=%20laptop-1.corp%20`))).status).toBe(200)
      expect(built.hostnames).toEqual(["laptop-1.corp"])
    })

    it(`${name} never sends the retired X-Config-Signature header`, async () => {
      const response = await handler()(event(path))
      expect(response.headers.get("x-config-signature")).toBeNull()
      expect(response.headers.get("x-ellmgate-config-signature")).toBe("signed")
    })
  }

  it("HEAD config returns 401 when unauthenticated", async () => {
    access.signOut()
    expect((await config.HEAD(event("/api/v1/device/config", "HEAD"))).status).toBe(401)
  })

  it("HEAD config passes the device-caller gate with the config purpose", async () => {
    expect((await config.HEAD(event("/api/v1/device/config", "HEAD"))).status).toBe(200)
    expect(gate.purposes).toEqual(["config"])
  })

  it("HEAD config returns the enrolment gate's refusal and no ETag", async () => {
    gate.refusal = Response.json({ code: "enrolled_device_required" }, { status: 403 })
    const response = await config.HEAD(event("/api/v1/device/config", "HEAD"))
    expect(response.status).toBe(403)
    expect(response.headers.get("etag")).toBeNull()
  })

  it("HEAD and GET config answer with the same ETag", async () => {
    const head = await config.HEAD(event("/api/v1/device/config", "HEAD"))
    const get = await config.GET(event("/api/v1/device/config"))
    expect(head.headers.get("etag")).toBe(get.headers.get("etag"))
    const conditional = new Request("http://localhost/api/v1/device/config", {
      method: "HEAD",
      headers: { Authorization: "Bearer test", "If-None-Match": head.headers.get("etag") ?? "" },
    })
    expect((await config.HEAD({ request: conditional, url: new URL(conditional.url) } as never)).status).toBe(304)
  })

  it("HEAD config answers with the caller's tenant ETag", async () => {
    const response = await config.HEAD(event(`/api/v1/device/config?tenantId=${FOREIGN_TENANT_ID}`, "HEAD"))
    expect(response.headers.get("etag")).toBe(`"etag-${HOME_TENANT_ID}"`)
  })

  it("the bootstrap tenant section carries no HMAC signing key or default persona", async () => {
    const body = (await (await bootstrap.POST(event("/api/v1/device/bootstrap"))).json()) as {
      tenant: Record<string, unknown>
    }
    expect(body.tenant.id).toBe(HOME_TENANT_ID)
    expect(body.tenant).not.toHaveProperty("configSigningKey")
    expect(body.tenant).not.toHaveProperty("defaultPersonaName")
  })

  it.each([['{"freshSignIn":"1"}'], ['{"freshSignIn":true,"tenantId":"x"}'], ["not json"]])(
    "refuses the bootstrap body %s with 400",
    async (raw) => {
      const request = new Request("http://localhost/api/v1/device/bootstrap", {
        method: "POST",
        headers: { Authorization: "Bearer test", "Content-Type": "application/json" },
        body: raw,
      })
      expect((await bootstrap.POST({ request, url: new URL(request.url) } as never)).status).toBe(400)
    },
  )

  it("accepts the typed fresh sign-in flag in the bootstrap body", async () => {
    const request = new Request("http://localhost/api/v1/device/bootstrap", {
      method: "POST",
      headers: { Authorization: "Bearer test", "Content-Type": "application/json" },
      body: JSON.stringify({ freshSignIn: true }),
    })
    expect((await bootstrap.POST({ request, url: new URL(request.url) } as never)).status).toBe(200)
  })
})
