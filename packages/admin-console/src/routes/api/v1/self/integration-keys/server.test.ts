import { beforeEach, describe, expect, mock, test } from "bun:test"

const tenantId = "10000000-0000-4000-8000-000000000001"
const userId = "10000000-0000-4000-8000-000000000002"
const approvalId = "10000000-0000-4000-8000-000000000003"
const policyId = "10000000-0000-4000-8000-000000000004"
const roleId = "10000000-0000-4000-8000-000000000005"
const token = "igk_test"
const tokenHash = "a".repeat(64)
const policy = {
  id: approvalId,
  policyId,
  label: "Workflow",
  expiresInHours: 720,
  roleIds: [roleId],
  allowedModelIds: ["openai:gpt-4"],
  mcpServerNames: [],
  rateLimitRpm: 30,
}

let hasSession: boolean
let approved: boolean
let inserted: Record<string, unknown> | undefined

const requireRole = mock(async (_request: Request, _permission: string) => ({
  tenantId,
  userId,
  session: hasSession ? {} : null,
}))
const recordCredentialChange = mock(async () => undefined)
const activeApproval = mock(async (_tx: unknown, requestedTenant: string, user: string, id: string) =>
  approved && requestedTenant === tenantId && user === userId && id === approvalId ? policy : undefined,
)

mock.module("#lib/server/auth.ts", () => ({ requireRole }))
mock.module("#lib/server/actor-user.ts", () => ({ resolveActorUserId: async () => userId }))
mock.module("#lib/server/console-change.ts", () => ({ recordCredentialChange }))
mock.module("#lib/server/integration-key-approval.ts", () => ({
  lockIntegrationKeyApprovalForIssuance: activeApproval,
}))
mock.module("#lib/server/integration-key-roles.ts", () => ({
  IntegrationKeyRoles: { assertAssignable: async () => undefined },
}))
mock.module("#lib/server/integration-access-key.ts", () => ({
  assertAssignableHumanUser: async () => undefined,
  assertActivatableMcpServerNames: async () => undefined,
  generateIntegrationPlaintextToken: async () => token,
  hashIntegrationToken: async () => tokenHash,
}))
mock.module("#lib/server/integration-service-user.ts", () => ({
  createIntegrationAgentRegistration: async () => "agent-id",
}))
mock.module("#db", () => ({
  db: () => ({}),
  withTenantDbTransaction: async (_tenantId: string, run: (tx: unknown) => Promise<unknown>) =>
    run({
      insert: () => ({
        values: async (row: Record<string, unknown>) => {
          inserted = row
        },
      }),
    }),
}))

const { useDedupeStore, createMemoryDedupeStore } = await import("#lib/server/operational-log-idempotency.ts")
const { POST } = await import("./+server")

function issue(body: unknown = { approvalId }, idempotencyKey?: string) {
  const headers = new Headers({ "Content-Type": "application/json" })
  if (idempotencyKey) headers.set("Idempotency-Key", idempotencyKey)
  const request = new Request("http://localhost/api/v1/self/integration-keys", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  })
  return POST({ request } as Parameters<typeof POST>[0])
}

describe("self-issued integration keys", () => {
  beforeEach(() => {
    useDedupeStore(createMemoryDedupeStore())
    hasSession = true
    approved = true
    inserted = undefined
    requireRole.mockClear()
    recordCredentialChange.mockClear()
    activeApproval.mockClear()
  })

  test("requires a console session and resolves approval for the actor and deployment", async () => {
    hasSession = false
    expect((await issue()).status).toBe(401)
    expect(activeApproval).not.toHaveBeenCalled()
    hasSession = true
    approved = false
    expect((await issue()).status).toBe(404)
    expect(activeApproval.mock.calls[0]?.slice(1)).toEqual([tenantId, userId, approvalId])
    expect(inserted).toBeUndefined()
    expect(recordCredentialChange).not.toHaveBeenCalled()
  })

  test("refuses client-controlled settings and derives the credential from approval", async () => {
    expect((await issue({ approvalId, expiresInHours: 1 })).status).toBe(400)
    expect(inserted).toBeUndefined()
    const before = Date.now()
    const result = await issue()
    const after = Date.now()
    expect(result.status).toBe(201)
    expect(result.headers.get("cache-control")).toBe("no-store")
    expect(requireRole.mock.calls[0]?.[1]).toBe("console_access")
    const { data } = await result.json()
    const deadline = Date.parse(data.expiresAt)
    expect(deadline).toBeGreaterThanOrEqual(before + 30 * 86400_000)
    expect(deadline).toBeLessThanOrEqual(after + 30 * 86400_000)
    expect(data.plaintextToken).toBe(token)
    expect(inserted).toMatchObject({
      tenantId,
      actingUserId: userId,
      assignedUserId: userId,
      approvalId,
      roleIds: [roleId],
      tokenHash,
    })
    expect(inserted).not.toHaveProperty("plaintextToken")
    expect(JSON.stringify(recordCredentialChange.mock.calls)).not.toContain(tokenHash)
  })

  test("omits the key on replay and audits issuance once", async () => {
    const replayKey = "integration-key-issue-0001"
    expect((await issue({ approvalId }, replayKey)).status).toBe(201)
    const replay = await issue({ approvalId }, replayKey)
    expect(replay.status).toBe(200)
    expect((await replay.json()).data).not.toHaveProperty("plaintextToken")
    expect(recordCredentialChange).toHaveBeenCalledTimes(1)
  })
})
