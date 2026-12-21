import { errorResponse as houseErrorResponse } from "@vindcom/platform-core/http/error-body"
import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import * as actualApiUtils from "#lib/server/api-utils.ts"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const KEY = "b0000000-0000-1000-8000-000000000002"
const USER = "c0000000-0000-1000-8000-000000000003"
const ROLE = "d0000000-0000-1000-8000-000000000004"
const AGENT = "e0000000-0000-1000-8000-000000000005"
const SERVICE_ACCOUNT = "f0000000-0000-1000-8000-000000000006"

class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

let currentRow: Record<string, unknown> | undefined
let updateSet: Record<string, unknown> | null
const hostnameUpdate = mock(async () => undefined)
const userUpdate = mock(async () => undefined)
const disableSyntheticUser = mock(async () => undefined)

function transactionDb() {
  const query = {
    from: () => query,
    where: () => query,
    limit: () => query,
    for: async () => [currentRow],
    set: (values: Record<string, unknown>) => {
      updateSet = values
      return query
    },
    returning: async () => [{ ...currentRow, ...updateSet }],
  }
  return {
    select: () => query,
    update: () => query,
    transaction: async (fn: (savepoint: { execute: () => Promise<void> }) => Promise<unknown>) =>
      fn({ execute: async () => undefined }),
  }
}

mock.module("#db", () => ({
  db: () => transactionDb(),
  withTenantDbTransaction: async (_tenantId: string, fn: (tx: ReturnType<typeof transactionDb>) => Promise<unknown>) =>
    fn(transactionDb()),
}))

mock.module("#schema", () => ({
  integrationAccessKeyTable: {
    id: "id",
    tenantId: "tenant_id",
    revoked: "revoked",
  },
  roleTable: {},
  mcpServerTable: { name: "name", tenantId: "tenant_id", credentialMode: "credential_mode" },
}))

let refusedRoleIds: readonly string[] = []
const checkedRoleIds: Array<readonly string[]> = []

mock.module("#lib/server/integration-key-roles.ts", () => ({
  IntegrationKeyRoles: {
    assertAssignable: async (_tenantId: string, roleIds: readonly string[]) => {
      checkedRoleIds.push(roleIds)
      if (roleIds.some((id) => refusedRoleIds.includes(id))) {
        const { validationError } = await import("@vindcom/platform-core/http/api-error")
        throw validationError("roleIds", "Integration keys can only use end-user roles.")
      }
    },
  },
}))

let securityManager = true
const permissionsAsked: unknown[] = []

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async (_request: Request, permission: unknown) => {
    permissionsAsked.push(permission)
    if (permission === "manage_security" && !securityManager) {
      throw new ApiError(403, "Insufficient permissions")
    }
    return { tenantId: TENANT, userId: USER, roles: ["admin"] }
  },
}))

mock.module("#lib/server/api-utils.ts", () => ({
  apiErrorResponse: houseErrorResponse,
  parseInput: actualApiUtils.parseInput,
  ApiError,
  parseBody: async (request: Request) => request.json(),
  handleError: (error: unknown) =>
    new Response(JSON.stringify({ error: error instanceof Error ? error.message : "error" }), {
      status: error instanceof ApiError ? error.status : 500,
    }),
}))

const auditCalls: Array<Record<string, unknown> | undefined> = []
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, _status: number, options?: Record<string, unknown>) => {
    auditCalls.push(options)
  },
}))

let canaryLicensed = true
const licenceChecks: string[] = []
mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => undefined,
  hasLicenseFeature: () => false,
  requireLicenseFeature: async (_tenantId: string, feature: string) => {
    licenceChecks.push(feature)
    if (!canaryLicensed) throw new ApiError(403, "license_required")
  },
}))

mock.module("#lib/server/integration-access-key.ts", () => ({
  integrationKeyMetadataColumns: {},
  assertAssignableHumanUser: async () => undefined,
  assertValidIpAllowlist: () => undefined,
  assertActivatableMcpServerNames: async () => undefined,
  enrichIntegrationKeyInfo: (row: Record<string, unknown>) => row,
  loadAssignedUserSummaries: async () => new Map(),
  toIntegrationKeyInfo: (row: Record<string, unknown>) => row,
  disableSyntheticIntegrationUser: disableSyntheticUser,
}))

mock.module("#lib/server/integration-service-user.ts", () => ({
  updateIntegrationAgentHostname: hostnameUpdate,
  updateIntegrationAgentUserId: userUpdate,
  clearIntegrationAgentHeartbeat: async () => undefined,
}))

const { PATCH, DELETE } = await import("./+server")

function seedRow(revoked = false, serviceAccountId: string | null = null) {
  currentRow = {
    id: KEY,
    tenantId: TENANT,
    actingUserId: USER,
    assignedUserId: serviceAccountId ? null : USER,
    serviceAccountId,
    agentRegistrationId: AGENT,
    label: "n8n",
    roleIds: [ROLE],
    allowedModelIds: ["openai:gpt-4o"],
    expiresAt: new Date("2030-01-01T00:00:00.000Z"),
    revoked,
    ipAllowlist: ["2001:db8::/32"],
    rateLimitRpm: 120,
    plantCanaryTokens: true,
    clientExecutionRules: [{ tool: "run", operation: "command", path: "job.argv", value: "" }],
    createdBy: USER,
    createdByEmail: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-02T00:00:00.000Z"),
    rotatedAt: null,
  }
}

describe("PATCH /api/v1/integration-access-keys/:id", () => {
  beforeEach(() => {
    seedRow()
    updateSet = null
    auditCalls.length = 0
    hostnameUpdate.mockClear()
    userUpdate.mockClear()
  })

  it("saves execution rules without re-enabling disabled client tools", async () => {
    currentRow = { ...currentRow, clientExecutionRules: [], allowClientDeclaredTools: false }
    const response = await PATCH({
      request: new Request(`http://localhost/api/v1/integration-access-keys/${KEY}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientExecutionRules: [{ tool: "run", operation: "command", path: "job.argv", value: "" }] }),
      }),
      params: { id: KEY },
    } as never)
    expect(response.status).toBe(200)
    expect(updateSet).toMatchObject({ clientExecutionRules: [{ tool: "run", operation: "command", path: "job.argv", value: "" }], allowClientDeclaredTools: false })
    expect(auditCalls).toHaveLength(1)
  })

  it("preserves omitted lifecycle and governance fields while updating the fleet record in the locked transaction", async () => {
    const res = await PATCH({
      request: new Request(`http://localhost/api/v1/integration-access-keys/${KEY}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "new-n8n" }),
      }),
      params: { id: KEY },
    } as never)

    expect(res.status).toBe(200)
    expect(updateSet).toMatchObject({
      label: "new-n8n",
      clientExecutionRules: [{ tool: "run", operation: "command", path: "job.argv", value: "" }],
      expiresAt: new Date("2030-01-01T00:00:00.000Z"),
      roleIds: [ROLE],
      allowedModelIds: ["openai:gpt-4o"],
      ipAllowlist: ["2001:db8::/32"],
      rateLimitRpm: 120,
    })
    expect(hostnameUpdate).toHaveBeenCalledWith(AGENT, "new-n8n")
    expect(userUpdate).not.toHaveBeenCalled()
    expect(auditCalls).toEqual([
      expect.objectContaining({
        resourceId: KEY,
        forceLog: true,
        details: { change: { v: 1, fields: ["label"], masked: [] } },
      }),
    ])
    expect(JSON.stringify(auditCalls)).not.toContain("new-n8n")
  })

  it("keeps the plant canary tokens switch when the body leaves it out and asks no licence", async () => {
    currentRow = { ...currentRow, plantCanaryTokens: false }
    licenceChecks.length = 0
    const res = await PATCH({
      request: new Request(`http://localhost/api/v1/integration-access-keys/${KEY}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "new-n8n" }),
      }),
      params: { id: KEY },
    } as never)
    expect(res.status).toBe(200)
    expect(updateSet).toMatchObject({ plantCanaryTokens: false })
    expect(licenceChecks).toEqual([])
  })

  it("turns canary planting off for the key under the secret scanning licence and audits the change", async () => {
    auditCalls.length = 0
    licenceChecks.length = 0
    canaryLicensed = true
    const res = await PATCH({
      request: new Request(`http://localhost/api/v1/integration-access-keys/${KEY}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plantCanaryTokens: false }),
      }),
      params: { id: KEY },
    } as never)
    expect(res.status).toBe(200)
    expect(licenceChecks).toEqual(["basicSecretScanning"])
    expect(updateSet).toMatchObject({ plantCanaryTokens: false })
    expect(auditCalls).toContainEqual(
      expect.objectContaining({
        action: "integration_access_key.canary_planting_changed",
        resource: "integration_access_key",
        resourceId: KEY,
        forceLog: true,
        details: { change: { v: 1, fields: ["plantCanaryTokens"], masked: ["plantCanaryTokens"] } },
      }),
    )
  })

  it("writes no canary audit row when the switch does not change", async () => {
    auditCalls.length = 0
    canaryLicensed = true
    const res = await PATCH({
      request: new Request(`http://localhost/api/v1/integration-access-keys/${KEY}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plantCanaryTokens: true }),
      }),
      params: { id: KEY },
    } as never)
    expect(res.status).toBe(200)
    expect(auditCalls.some((call) => call?.action === "integration_access_key.canary_planting_changed")).toBe(false)
  })

  it("refuses an AI manager without manage_security who turns canary planting off, before any write", async () => {
    securityManager = false
    canaryLicensed = true
    const res = await PATCH({
      request: new Request(`http://localhost/api/v1/integration-access-keys/${KEY}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plantCanaryTokens: false }),
      }),
      params: { id: KEY },
    } as never)
    expect(res.status).toBe(403)
    expect(updateSet).toBeNull()
    securityManager = true
  })

  it("lets an AI manager without manage_security edit other fields or resend the unchanged switch", async () => {
    securityManager = false
    canaryLicensed = true
    permissionsAsked.length = 0
    for (const body of [{ label: "renamed" }, { label: "renamed", plantCanaryTokens: true }]) {
      const res = await PATCH({
        request: new Request(`http://localhost/api/v1/integration-access-keys/${KEY}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
        params: { id: KEY },
      } as never)
      expect(res.status).toBe(200)
    }
    expect(permissionsAsked).not.toContain("manage_security")
    securityManager = true
  })

  it("refuses the switch without the secret scanning licence before any write", async () => {
    canaryLicensed = false
    const res = await PATCH({
      request: new Request(`http://localhost/api/v1/integration-access-keys/${KEY}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plantCanaryTokens: false }),
      }),
      params: { id: KEY },
    } as never)
    expect(res.status).toBe(403)
    expect(updateSet).toBeNull()
    canaryLicensed = true
  })

  it("refuses to bind the key to a role that carries console permissions", async () => {
    refusedRoleIds = ["e0000000-0000-4000-8000-0000000000ad"]
    const res = await PATCH({
      request: new Request(`http://localhost/api/v1/integration-access-keys/${KEY}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ roleIds: ["e0000000-0000-4000-8000-0000000000ad"] }),
      }),
      params: { id: KEY },
    } as never)

    expect(res.status).toBe(400)
    expect(checkedRoleIds.at(-1)).toEqual(["e0000000-0000-4000-8000-0000000000ad"])
    expect(updateSet).toBeNull()
    refusedRoleIds = []
  })

  it("rejects a revoked key before any fleet side effect", async () => {
    seedRow(true)
    const res = await PATCH({
      request: new Request(`http://localhost/api/v1/integration-access-keys/${KEY}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "new-n8n" }),
      }),
      params: { id: KEY },
    } as never)

    expect(res.status).toBe(409)
    expect(updateSet).toBeNull()
    expect(hostnameUpdate).not.toHaveBeenCalled()
    expect(userUpdate).not.toHaveBeenCalled()
  })

  it("refuses to reassign a service-account key to a human", async () => {
    seedRow(false, SERVICE_ACCOUNT)
    const res = await PATCH({
      request: new Request(`http://localhost/api/v1/integration-access-keys/${KEY}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assignedUserId: USER }),
      }),
      params: { id: KEY },
    } as never)

    expect(res.status).toBe(409)
    expect(updateSet).toBeNull()
    expect(userUpdate).not.toHaveBeenCalled()
    expect(auditCalls).toEqual([])
  })
})

describe("DELETE /api/v1/integration-access-keys/:id", () => {
  beforeEach(() => {
    seedRow()
    updateSet = null
    auditCalls.length = 0
    disableSyntheticUser.mockClear()
  })

  const remove = () =>
    DELETE({
      request: new Request(`http://localhost/api/v1/integration-access-keys/${KEY}`, { method: "DELETE" }),
      params: { id: KEY },
    } as never)

  it("revokes the key and answers 204 with no body", async () => {
    const res = await remove()
    expect(res.status).toBe(204)
    expect(await res.text()).toBe("")
    expect(res.headers.get("cache-control")).toBe("no-store")
    expect(updateSet).toMatchObject({ revoked: true, rotationReceiptTokenEnc: null })
    expect(disableSyntheticUser).toHaveBeenCalledWith(USER)
    expect(auditCalls.at(-1)).toEqual(
      expect.objectContaining({ resourceId: KEY, details: { change: { v: 1, fields: ["revoked"], masked: [] } } }),
    )
  })

  it("revokes a service-account key without disabling its shared identity", async () => {
    seedRow(false, SERVICE_ACCOUNT)
    expect((await remove()).status).toBe(204)
    expect(updateSet).toMatchObject({ revoked: true, rotationReceiptTokenEnc: null })
    expect(disableSyntheticUser).not.toHaveBeenCalled()
    expect(auditCalls).toEqual([
      expect.objectContaining({
        resourceId: KEY,
        details: { serviceAccountId: SERVICE_ACCOUNT, change: { v: 1, fields: ["revoked"], masked: [] } },
      }),
    ])
  })

  it("answers 204 without writing again for a key that is already revoked", async () => {
    seedRow(true)
    expect((await remove()).status).toBe(204)
    expect(updateSet).toBeNull()
    expect(disableSyntheticUser).not.toHaveBeenCalled()
    expect(auditCalls).toEqual([])
  })

  it("answers 404 when the key is not in the caller's tenant", async () => {
    currentRow = undefined
    expect((await remove()).status).toBe(404)
    expect(updateSet).toBeNull()
  })
})

afterAll(() => {
  mock.restore()
})
