import { errorResponse as houseErrorResponse } from "@vindcom/platform-core/http/error-body"
import { describe, it, expect, mock, beforeEach } from "bun:test"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const HUMAN = "b0000000-0000-1000-8000-000000000002"
const SERVICE = "c0000000-0000-1000-8000-000000000003"

let userRows: Array<{
  id: string
  tenantId: string
  enabled: boolean
  idpUserId: string
}> = []

class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}

mock.module("#lib/server/api-utils.ts", () => ({
  apiErrorResponse: houseErrorResponse,
  ApiError,
}))

mock.module("#lib/server/secret-fields.ts", () => ({
  encryptTenantField: async () => "encrypted",
  readTenantField: async <T>(value: T) => value,
}))

mock.module("#db", () => ({
  db: () => makeDb(),
  withTenantDbTransaction: async (_tenantId: string, fn: (tx: ReturnType<typeof makeDb>) => Promise<unknown>) =>
    fn(makeDb()),
}))

function makeDb() {
  const query = {
    where: () => ({
      limit: async () => userRows,
    }),
  }
  return {
    select: () => ({
      from: () => ({
        where: query.where,
        innerJoin: () => query,
      }),
    }),
  }
}

mock.module("#schema", () => ({
  userTable: {
    id: "id",
    tenantId: "tenant_id",
    enabled: "enabled",
    idpUserId: "idp_user_id",
  },
  integrationAccessKeyTable: {},
  integrationKeyApprovalTable: {},
  integrationKeyPolicyTable: {},
  integrationServiceAccountTable: {},
  tenantTable: {},
  llmConfigTable: {},
  agentPersonaTable: {},
  policyTable: {},
  mcpServerTable: { name: "name", tenantId: "tenant_id", credentialMode: "credential_mode" },
  agentRegistrationTable: {},
  roleTable: {},
}))

const { assertAssignableHumanUser, integrationKeyAssignedPersonDisabled, integrationKeyHasEnabledAssignedUser } =
  await import("./integration-access-key")

describe("assertAssignableHumanUser", () => {
  beforeEach(() => {
    userRows = []
  })

  it("accepts enabled human users in tenant", async () => {
    userRows = [{ id: HUMAN, tenantId: TENANT, enabled: true, idpUserId: "oidc-subject" }]
    await expect(assertAssignableHumanUser(TENANT, HUMAN)).resolves.toBeUndefined()
  })

  it("rejects missing users", async () => {
    userRows = []
    await expect(assertAssignableHumanUser(TENANT, HUMAN)).rejects.toMatchObject({ status: 404 })
  })

  it("rejects disabled users", async () => {
    userRows = [{ id: HUMAN, tenantId: TENANT, enabled: false, idpUserId: "oidc-subject" }]
    await expect(assertAssignableHumanUser(TENANT, HUMAN)).rejects.toMatchObject({ status: 400 })
  })

  it("rejects integration service accounts", async () => {
    userRows = [{ id: SERVICE, tenantId: TENANT, enabled: true, idpUserId: "integration:key-1" }]
    await expect(assertAssignableHumanUser(TENANT, SERVICE)).rejects.toMatchObject({ status: 400 })
  })

  it("accepts a legacy key only when its enabled acting subject is its integration service user", async () => {
    userRows = [{ id: SERVICE, tenantId: TENANT, enabled: true, idpUserId: "integration:key-1" }]
    await expect(
      integrationKeyHasEnabledAssignedUser({
        id: "key-1",
        tenantId: TENANT,
        actingUserId: SERVICE,
        assignedUserId: null,
      } as never),
    ).resolves.toBe(true)
  })

  it("rejects a legacy key if its acting subject is a human user", async () => {
    userRows = [{ id: HUMAN, tenantId: TENANT, enabled: true, idpUserId: "oidc-subject" }]
    await expect(
      integrationKeyHasEnabledAssignedUser({
        id: "key-1",
        tenantId: TENANT,
        actingUserId: HUMAN,
        assignedUserId: null,
      } as never),
    ).resolves.toBe(false)
  })
})

describe("integrationKeyAssignedPersonDisabled", () => {
  const assigned = { id: "key-1", tenantId: TENANT, actingUserId: HUMAN, assignedUserId: HUMAN } as never

  beforeEach(() => {
    userRows = []
  })

  it("reports a key whose assigned person is disabled", async () => {
    userRows = [{ id: HUMAN, tenantId: TENANT, enabled: false, idpUserId: "oidc-subject" }]
    await expect(integrationKeyAssignedPersonDisabled(assigned)).resolves.toBe(true)
  })

  it("does not report an enabled or missing person", async () => {
    userRows = [{ id: HUMAN, tenantId: TENANT, enabled: true, idpUserId: "oidc-subject" }]
    await expect(integrationKeyAssignedPersonDisabled(assigned)).resolves.toBe(false)
    userRows = []
    await expect(integrationKeyAssignedPersonDisabled(assigned)).resolves.toBe(false)
  })

  it("never reports a legacy key, a disabled service account or a key acting for someone else", async () => {
    userRows = [{ id: SERVICE, tenantId: TENANT, enabled: false, idpUserId: "integration:key-1" }]
    await expect(
      integrationKeyAssignedPersonDisabled({
        id: "key-1",
        tenantId: TENANT,
        actingUserId: SERVICE,
        assignedUserId: null,
      } as never),
    ).resolves.toBe(false)
    await expect(
      integrationKeyAssignedPersonDisabled({
        id: "key-1",
        tenantId: TENANT,
        actingUserId: SERVICE,
        assignedUserId: SERVICE,
      } as never),
    ).resolves.toBe(false)
    userRows = [{ id: HUMAN, tenantId: TENANT, enabled: false, idpUserId: "oidc-subject" }]
    await expect(
      integrationKeyAssignedPersonDisabled({
        id: "key-1",
        tenantId: TENANT,
        actingUserId: SERVICE,
        assignedUserId: HUMAN,
      } as never),
    ).resolves.toBe(false)
  })
})
