import { describe, it, expect, mock, beforeEach } from "bun:test"

const mockRequireGatewayService = mock(() => {})
const mockFindIntegrationKeyByHash = mock(
  async () =>
    null as Awaited<ReturnType<typeof import("#lib/server/integration-access-key.ts").findIntegrationKeyByHash>>,
)
const mockHashIntegrationToken = mock(async (token: string) => `hash-${token}`)
const mockIntegrationKeyTokenIsUsable = mock(() => true)
const mockIntegrationKeyHasEnabledAssignedUser = mock(async () => true)
const mockIntegrationKeyAssignedPersonDisabled = mock(async () => false)
const mockIntegrationKeyRolesBelongToTenant = mock(async () => true)
const mockIntegrationKeyAllowedModelIdsAreValid = mock(() => true)
const mockResolveConfiguredIntegrationTenantId = mock(async () => "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c22")
const mockTouchIntegrationAgentHeartbeat = mock(async () => {})
const mockPurgeExpiredRotationReceipt = mock(async () => {})

mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: mockRequireGatewayService,
}))

mock.module("#lib/server/integration-access-key.ts", () => ({
  findIntegrationKeyByHash: mockFindIntegrationKeyByHash,
  hashIntegrationToken: mockHashIntegrationToken,
  integrationKeyTokenIsUsable: mockIntegrationKeyTokenIsUsable,
  integrationKeyHasEnabledAssignedUser: mockIntegrationKeyHasEnabledAssignedUser,
  integrationKeyAssignedPersonDisabled: mockIntegrationKeyAssignedPersonDisabled,
  integrationKeyRolesBelongToTenant: mockIntegrationKeyRolesBelongToTenant,
  integrationKeyAllowedModelIdsAreValid: mockIntegrationKeyAllowedModelIdsAreValid,
  resolveConfiguredIntegrationTenantId: mockResolveConfiguredIntegrationTenantId,
  purgeExpiredRotationReceipt: mockPurgeExpiredRotationReceipt,
}))

mock.module("#lib/server/integration-service-user.ts", () => ({
  touchIntegrationAgentHeartbeat: mockTouchIntegrationAgentHeartbeat,
}))

const { POST } = await import("./+server")

function makeRequest(body: unknown, auth = "Bearer gateway-token"): Request {
  return new Request("http://localhost/internal/v1/gateway/integration-access-keys/validations", {
    method: "POST",
    headers: {
      Authorization: auth,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  })
}

describe("POST /internal/v1/gateway/integration-access-keys/validations", () => {
  beforeEach(() => {
    mockRequireGatewayService.mockClear()
    mockFindIntegrationKeyByHash.mockClear()
    mockHashIntegrationToken.mockClear()
    mockIntegrationKeyTokenIsUsable.mockClear()
    mockIntegrationKeyHasEnabledAssignedUser.mockClear()
    mockIntegrationKeyRolesBelongToTenant.mockClear()
    mockIntegrationKeyAllowedModelIdsAreValid.mockClear()
    mockResolveConfiguredIntegrationTenantId.mockClear()
    mockTouchIntegrationAgentHeartbeat.mockClear()
    mockIntegrationKeyTokenIsUsable.mockReturnValue(true)
    mockIntegrationKeyHasEnabledAssignedUser.mockResolvedValue(true)
    mockIntegrationKeyAssignedPersonDisabled.mockClear()
    mockIntegrationKeyAssignedPersonDisabled.mockResolvedValue(false)
    mockIntegrationKeyRolesBelongToTenant.mockResolvedValue(true)
    mockIntegrationKeyAllowedModelIdsAreValid.mockReturnValue(true)
    mockResolveConfiguredIntegrationTenantId.mockResolvedValue("0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c22")
  })

  it("accepts only the token hash and refuses a plaintext token or extra fields", async () => {
    for (const body of [
      { token: "igk_abc" },
      { tokenHash: "b".repeat(64), token: "igk_abc" },
      { tokenHash: "short" },
    ]) {
      const res = await POST({ request: makeRequest(body) } as never)
      expect(res.status).toBe(400)
    }
    expect(mockFindIntegrationKeyByHash).not.toHaveBeenCalled()
    expect(mockHashIntegrationToken).not.toHaveBeenCalled()
  })

  it("returns 404 integration_key_not_found when key is missing", async () => {
    mockFindIntegrationKeyByHash.mockResolvedValue(null)
    const res = await POST({ request: makeRequest({ tokenHash: "b".repeat(64) }) } as never)
    expect(res.status).toBe(404)
  })

  it("returns 404 integration_key_not_found when key is revoked or expired", async () => {
    mockFindIntegrationKeyByHash.mockResolvedValue({
      id: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c21",
      tenantId: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c22",
      actingUserId: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c23",
      tokenHash: "hash",
      label: "n8n",
      roleIds: ["0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c25"],
      allowedModelIds: [],
      expiresAt: null,
      revoked: true,
      ipAllowlist: [],
      rateLimitRpm: null,
      createdBy: "admin-1",
      createdByEmail: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    mockIntegrationKeyTokenIsUsable.mockReturnValue(false)
    const res = await POST({ request: makeRequest({ tokenHash: "a".repeat(64) }) } as never)
    expect(res.status).toBe(404)
  })

  it("returns validate payload for active key", async () => {
    mockFindIntegrationKeyByHash.mockResolvedValue({
      id: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c21",
      tenantId: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c22",
      actingUserId: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c23",
      agentRegistrationId: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c24",
      tokenHash: "hash",
      label: "n8n",
      roleIds: ["0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c25"],
      allowedModelIds: ["azure:deploy"],
      clientExecutionRules: [{ tool: "run", operation: "command", path: "job.argv", value: "" }],
      expiresAt: null,
      revoked: false,
      ipAllowlist: ["10.0.0.0/8"],
      rateLimitRpm: 120,
      createdBy: "admin-1",
      createdByEmail: "admin@example.test",
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const res = await POST({ request: makeRequest({ tokenHash: "c".repeat(64) }) } as never)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data.keyId).toBe("0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c21")
    expect(body.data.agentRegistrationId).toBe("0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c24")
    expect(body.data.roleIds).toEqual(["0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c25"])
    expect(body.data.allowedModelIds).toEqual(["azure:deploy"])
    expect(body.data.clientExecutionRules).toEqual([{ tool: "run", operation: "command", path: "job.argv", value: "" }])
    expect(body.data.plantCanaryTokens).toBe(true)
    expect(mockRequireGatewayService).toHaveBeenCalled()
    expect(mockTouchIntegrationAgentHeartbeat).toHaveBeenCalledWith("0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c24")
  })

  it("sends the key's plant canary tokens switch to the gateway", async () => {
    mockFindIntegrationKeyByHash.mockResolvedValue({
      id: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c21",
      tenantId: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c22",
      actingUserId: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c23",
      agentRegistrationId: null,
      tokenHash: "hash",
      label: "n8n",
      roleIds: ["0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c25"],
      allowedModelIds: [],
      expiresAt: null,
      revoked: false,
      ipAllowlist: [],
      clientExecutionRules: [],
      rateLimitRpm: null,
      plantCanaryTokens: false,
      createdBy: "admin-1",
      createdByEmail: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    mockIntegrationKeyTokenIsUsable.mockReturnValue(true)
    const res = await POST({ request: makeRequest({ tokenHash: "d".repeat(64) }) } as never)
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.data.plantCanaryTokens).toBe(false)
  })

  it("purges a stored rotation receipt once the key validates", async () => {
    mockPurgeExpiredRotationReceipt.mockClear()
    const row = {
      id: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c21",
      tenantId: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c22",
      actingUserId: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c23",
      agentRegistrationId: null,
      tokenHash: "hash",
      label: "n8n",
      roleIds: ["0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c25"],
      allowedModelIds: [],
      expiresAt: null,
      revoked: false,
      ipAllowlist: [],
      clientExecutionRules: [],
      rateLimitRpm: null,
      createdBy: "admin-1",
      createdByEmail: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      rotationReceiptIdempotencyKey: "11111111-1111-4111-8111-111111111111",
      rotationReceiptOverlapSeconds: 60,
      rotationReceiptTokenEnc: "encrypted-receipt",
      rotationReceiptExpiresAt: new Date(Date.now() - 60_000),
    }
    mockFindIntegrationKeyByHash.mockResolvedValue(row)
    const res = await POST({ request: makeRequest({ tokenHash: "c".repeat(64) }) } as never)
    expect(res.status).toBe(200)
    expect(mockPurgeExpiredRotationReceipt).toHaveBeenCalledWith(row)
  })

  it("answers 403 user_disabled for a usable key whose assigned person is disabled", async () => {
    mockFindIntegrationKeyByHash.mockResolvedValue({
      id: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c21",
      tenantId: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c22",
      actingUserId: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c23",
      assignedUserId: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c23",
      tokenHash: "hash",
      label: "n8n",
      roleIds: ["0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c25"],
      allowedModelIds: [],
      expiresAt: null,
      revoked: false,
      ipAllowlist: [],
      rateLimitRpm: null,
      createdBy: "admin-1",
      createdByEmail: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      rotatedAt: null,
    })
    mockIntegrationKeyHasEnabledAssignedUser.mockResolvedValue(false)
    mockIntegrationKeyAssignedPersonDisabled.mockResolvedValue(true)

    const res = await POST({ request: makeRequest({ tokenHash: "c".repeat(64) }) } as never)
    expect(res.status).toBe(403)
    expect(res.headers.get("x-ellmgate-error-code")).toBe("user_disabled")
    expect(mockTouchIntegrationAgentHeartbeat).not.toHaveBeenCalled()
  })

  it("never asks about the assigned person for a token that is not usable", async () => {
    mockFindIntegrationKeyByHash.mockResolvedValue(null)
    mockIntegrationKeyAssignedPersonDisabled.mockResolvedValue(true)
    const res = await POST({ request: makeRequest({ tokenHash: "d".repeat(64) }) } as never)
    expect(res.status).toBe(404)
    expect(mockIntegrationKeyAssignedPersonDisabled).not.toHaveBeenCalled()
  })

  it("returns 404 integration_key_not_found when the assigned user is foreign to the deployment tenant or otherwise unusable", async () => {
    mockFindIntegrationKeyByHash.mockResolvedValue({
      id: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c21",
      tenantId: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c22",
      actingUserId: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c23",
      assignedUserId: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c23",
      tokenHash: "hash",
      label: "n8n",
      roleIds: ["0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c25"],
      allowedModelIds: [],
      expiresAt: null,
      revoked: false,
      ipAllowlist: [],
      rateLimitRpm: null,
      createdBy: "admin-1",
      createdByEmail: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      rotatedAt: null,
    })
    mockIntegrationKeyHasEnabledAssignedUser.mockResolvedValue(false)

    const res = await POST({ request: makeRequest({ tokenHash: "c".repeat(64) }) } as never)
    expect(res.status).toBe(404)
    expect(mockTouchIntegrationAgentHeartbeat).not.toHaveBeenCalled()
  })

  it("returns 404 integration_key_not_found when a configured role no longer belongs to the deployment tenant", async () => {
    mockFindIntegrationKeyByHash.mockResolvedValue({
      id: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c21",
      tenantId: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c22",
      actingUserId: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c23",
      assignedUserId: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c23",
      tokenHash: "hash",
      label: "n8n",
      roleIds: ["0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c25"],
      allowedModelIds: [],
      expiresAt: null,
      revoked: false,
      ipAllowlist: [],
      rateLimitRpm: null,
      createdBy: "admin-1",
      createdByEmail: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      rotatedAt: null,
    })
    mockIntegrationKeyRolesBelongToTenant.mockResolvedValue(false)

    const res = await POST({ request: makeRequest({ tokenHash: "c".repeat(64) }) } as never)
    expect(res.status).toBe(404)
  })

  it("returns 404 integration_key_not_found when a legacy model restriction contains a header delimiter", async () => {
    mockFindIntegrationKeyByHash.mockResolvedValue({
      id: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c21",
      tenantId: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c22",
      actingUserId: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c23",
      assignedUserId: "0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c23",
      tokenHash: "hash",
      label: "n8n",
      roleIds: ["0b6a3c1e-2d4f-4a5b-8c6d-7e8f9a0b1c25"],
      allowedModelIds: ["openai:gpt-4o,admin:all"],
      expiresAt: null,
      revoked: false,
      ipAllowlist: [],
      rateLimitRpm: null,
      createdBy: "admin-1",
      createdByEmail: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      rotatedAt: null,
    })
    mockIntegrationKeyAllowedModelIdsAreValid.mockReturnValue(false)

    const res = await POST({ request: makeRequest({ tokenHash: "c".repeat(64) }) } as never)
    expect(res.status).toBe(404)
  })
})
