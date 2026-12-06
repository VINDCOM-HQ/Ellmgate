import { beforeEach, describe, expect, it, mock } from "bun:test"
import { License } from "@vindcom/platform-core/schemas/license"
import { ApiError } from "#lib/server/api-utils.ts"

import * as actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({ ...actualEnv, env: () => ({}) }))

const TENANT = "a0000000-0000-1000-8000-000000000001"
const ALICE = { id: "e0000000-0000-4000-8000-00000000000a", displayName: "Alice", email: "alice@corp.example" }
const BOB = { id: "e0000000-0000-4000-8000-00000000000b", displayName: "Bob", email: "bob@corp.example" }

type AuthOutcome = "security" | "viewer" | "forbidden" | "unauthenticated"

let authOutcome: AuthOutcome = "security"
let features: License.Features = License.DEFAULT_FEATURES.enterprise
let configured = true
let scope: ReadonlySet<string> | null = null
const roleRequests: unknown[] = []
const tenantsRead: string[] = []

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async (_request: Request, roles: unknown) => {
    roleRequests.push(roles)
    if (authOutcome === "unauthenticated") throw new ApiError(401, "Unauthorized")
    if (authOutcome === "forbidden") throw new ApiError(403, "Forbidden")
    return { tenantId: TENANT, userId: "u", email: "admin@example.com", roles: [], session: null }
  },
}))
mock.module("#lib/server/license-features.ts", () => ({
  requireLicenseFeature: async (_tenantId: string, feature: License.FeatureFlagKey) => {
    if (!License.hasFeature(features, feature)) {
      throw new ApiError(403, "This feature requires an Enterprise license.", "license_required")
    }
    return { features }
  },
}))
mock.module("#lib/server/email/security-recipients.ts", () => ({
  loadSecurityRecipients: async (tenantId: string) => {
    tenantsRead.push(tenantId)
    return [ALICE, BOB]
  },
}))
mock.module("#lib/server/department-auth.ts", () => ({
  getMergedPermissionFlags: async () =>
    authOutcome === "viewer"
      ? { console_access: true, view_configuration: true }
      : { console_access: true, manage_security: true },
}))
mock.module("#lib/server/email/mail-settings-store.ts", () => ({ mailConfigured: async () => configured }))
mock.module("#lib/server/user-directory-scope.ts", () => ({
  resolveUserDirectoryUserIds: async () => scope,
  isVisibleInDirectory: (visible: ReadonlySet<string> | null, id: string) => visible === null || visible.has(id),
}))

const { GET } = await import("./+server")

function read(url = "http://localhost/api/v1/security-config/canary-tokens/email-recipients") {
  return GET({ request: new Request(url) } as never) as Promise<Response>
}

describe("canary email recipients API", () => {
  beforeEach(() => {
    authOutcome = "security"
    features = License.DEFAULT_FEATURES.enterprise
    configured = true
    scope = null
    roleRequests.length = 0
    tenantsRead.length = 0
  })

  it("answers 401 to an unauthenticated caller", async () => {
    authOutcome = "unauthenticated"
    expect((await read()).status).toBe(401)
    expect(tenantsRead).toEqual([])
  })

  it("answers 403 to a caller without manage_security or view_configuration", async () => {
    authOutcome = "forbidden"
    expect((await read()).status).toBe(403)
    expect(roleRequests).toEqual([["manage_security", "view_configuration"]])
    expect(tenantsRead).toEqual([])
  })

  it("answers the licence 403 without security policies", async () => {
    features = License.DEFAULT_FEATURES.community
    const response = await read()
    expect(response.status).toBe(403)
    expect((await response.json()).error.code).toBe("license_required")
    expect(tenantsRead).toEqual([])
  })

  it("lists the security administrators of the caller's tenant only and says whether mail is set up", async () => {
    const response = await read(
      "http://localhost/api/v1/security-config/canary-tokens/email-recipients?tenantId=b0000000-0000-1000-8000-000000000002",
    )
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect((await response.json()).data).toEqual({ mailConfigured: true, candidateCount: 2, candidates: [ALICE, BOB] })
    expect(tenantsRead).toEqual([TENANT])
  })

  it("gives a view_configuration reader without manage_security the count only, never names or addresses", async () => {
    authOutcome = "viewer"
    const response = await read()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    const body = await response.text()
    expect(JSON.parse(body).data).toEqual({ mailConfigured: true, candidateCount: 2, candidates: [] })
    for (const person of [ALICE, BOB]) {
      expect(body).not.toContain(person.email)
      expect(body).not.toContain(person.displayName)
      expect(body).not.toContain(person.id)
    }
  })

  it("counts only the administrators inside a reader's directory scope", async () => {
    authOutcome = "viewer"
    scope = new Set([BOB.id])
    expect((await (await read()).json()).data).toEqual({ mailConfigured: true, candidateCount: 1, candidates: [] })
  })

  it("lists only administrators inside the caller's user directory scope", async () => {
    scope = new Set([BOB.id])
    expect((await (await read()).json()).data.candidates).toEqual([BOB])
  })

  it("reports mail as not configured so the page can link to the Email settings", async () => {
    configured = false
    expect((await (await read()).json()).data.mailConfigured).toBe(false)
  })
})
