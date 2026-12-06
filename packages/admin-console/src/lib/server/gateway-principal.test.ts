import { errorResponse as houseErrorResponse } from "@vindcom/platform-core/http/error-body"
import { describe, it, expect, mock, beforeEach } from "bun:test"
import { mockAuditSigningKey } from "#lib/server/audit-signing.test-support.ts"

mockAuditSigningKey()

class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message)
  }
}

const TENANT_ID = "11111111-1111-4111-8111-111111111111"
const FOREIGN_TENANT_ID = "00000000-0000-4000-8000-0000000000ff"
const VICTIM_DB_ID = "d0ae6ba9-e6a6-4d9a-a3f0-f920219be2cd"
const ATTACKER_DB_ID = "9c1f2b3a-4d5e-4f60-8a71-2b3c4d5e6f70"
const ENTRA_OID = "7b77f1b0-76d2-4110-8bde-fc646ac956a1"
const OKTA_SUB = "00u1a2b3c4d5e6f7g8h9"
const AUTH0_SUB = "auth0|65f1a2b3c4d5e6f7a8b9c0d1"
const GOOGLE_SUB = "104857362910485736291"
const KEYCLOAK_SUB = "b1c2d3e4-5f60-4a7b-8c9d-0e1f2a3b4c5d"

const LOCAL_ISSUER = "https://console.example.internal"
const OKTA_ISSUER = "https://example.okta.com/oauth2/default"
const ENTRA_ISSUER = "https://login.microsoftonline.com/72f988bf-86f1-41af-91ab-2d7cd011db47/v2.0"

interface UserRow {
  id: string
  enabled: boolean
  tenantId: string
}

const usersByDbId = new Map<string, UserRow>()
const usersByIdpSubject = new Map<string, UserRow>()
const ensureUserCalls: { tenantId: string; userId: string; email: string; displayName: string }[] = []
let ensureUserThrows: Error | null = null

mock.module("#lib/server/api-utils.ts", () => ({
  apiErrorResponse: houseErrorResponse,
  ApiError,
}))
mock.module("#schema", () => ({
  userTable: {
    id: "COL:user.id",
    tenantId: "COL:user.tenant_id",
    idpUserId: "COL:user.idp_user_id",
    entraObjectId: "COL:user.entra_object_id",
    enabled: "COL:user.enabled",
  },
}))

mock.module("#lib/server/idp-directory.ts", () => ({
  isUuidString: (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value),
}))

mock.module("#lib/server/identity-provider-store.ts", () => ({
  IdentityProviderStore: { ssoEnv: () => ({ SSO_PROVIDER: "oidc" }) },
}))

mock.module("#lib/server/auto-provision.ts", () => ({
  ensureUser: async (params: { tenantId: string; userId: string; email: string; displayName: string }) => {
    if (ensureUserThrows) throw ensureUserThrows
    ensureUserCalls.push(params)
    const row: UserRow = { id: `provisioned-${params.userId}`, enabled: true, tenantId: params.tenantId }
    usersByIdpSubject.set(`${params.tenantId}:${params.userId}`, row)
  },
}))

mock.module("#db", () => ({
  db: () => ({
    select() {
      return {
        from() {
          return {
            where(clause: unknown) {
              const serialised = JSON.stringify(clause)
              const bySubject = serialised.includes("COL:user.idp_user_id")
              return {
                async limit() {
                  const table = bySubject ? usersByIdpSubject : usersByDbId
                  for (const [key, row] of table) {
                    const identifier = bySubject ? key.split(/:(.*)/s)[1]! : key
                    if (!serialised.includes(identifier)) continue
                    if (!serialised.includes(row.tenantId)) continue
                    return [{ id: row.id, enabled: row.enabled }]
                  }
                  return []
                },
              }
            },
          }
        },
      }
    },
  }),
}))

const { resolvePrincipalForGateway, LOOKUP_BY_PRIMARY_KEY, LOOKUP_BY_IDP_SUBJECT } = await import("./gateway-principal")

function seedIdpUser(tenantId: string, subject: string, row: Partial<UserRow> & { id: string }) {
  usersByIdpSubject.set(`${tenantId}:${subject}`, { enabled: true, tenantId, ...row })
}

function seedDbUser(row: UserRow) {
  usersByDbId.set(row.id, row)
}

const localIssuerConfig = { localIssuer: LOCAL_ISSUER }

describe("resolvePrincipalForGateway — the impersonation vector", () => {
  beforeEach(() => {
    usersByDbId.clear()
    usersByIdpSubject.clear()
    ensureUserCalls.length = 0
    ensureUserThrows = null
  })

  it("refuses a foreign-issuer token whose subject is a colleague's userTable.id", async () => {
    seedDbUser({ id: VICTIM_DB_ID, enabled: true, tenantId: TENANT_ID })

    await expect(
      resolvePrincipalForGateway(
        {
          issuer: OKTA_ISSUER,
          tenantId: TENANT_ID,
          subject: VICTIM_DB_ID,
          email: "attacker@example.com",
          displayName: "Attacker",
          groups: [],
          allowJitProvisioning: false,
        },
        localIssuerConfig,
      ),
    ).rejects.toMatchObject({ status: 404 })
  })

  it("does not hand a foreign-issuer caller the colleague's row even when JIT is enabled", async () => {
    seedDbUser({ id: VICTIM_DB_ID, enabled: true, tenantId: TENANT_ID })

    const resolved = await resolvePrincipalForGateway(
      {
        issuer: OKTA_ISSUER,
        tenantId: TENANT_ID,
        subject: VICTIM_DB_ID,
        email: "attacker@example.com",
        displayName: "Attacker",
        groups: [],
        allowJitProvisioning: true,
      },
      localIssuerConfig,
    )

    expect(resolved.userId).not.toBe(VICTIM_DB_ID)
    expect(resolved.lookup).toBe(LOOKUP_BY_IDP_SUBJECT)
    expect(ensureUserCalls[0]?.userId).toBe(VICTIM_DB_ID)
  })

  it("never consults the primary key for a foreign issuer", async () => {
    seedDbUser({ id: ATTACKER_DB_ID, enabled: true, tenantId: TENANT_ID })
    seedIdpUser(TENANT_ID, OKTA_SUB, { id: VICTIM_DB_ID })

    const resolved = await resolvePrincipalForGateway(
      {
        issuer: OKTA_ISSUER,
        tenantId: TENANT_ID,
        subject: OKTA_SUB,
        email: "person@example.com",
        displayName: "Person",
        groups: [],
        allowJitProvisioning: false,
      },
      localIssuerConfig,
    )

    expect(resolved.userId).toBe(VICTIM_DB_ID)
    expect(resolved.lookup).toBe(LOOKUP_BY_IDP_SUBJECT)
  })
})

describe("resolvePrincipalForGateway — per IdP subject shape", () => {
  beforeEach(() => {
    usersByDbId.clear()
    usersByIdpSubject.clear()
    ensureUserCalls.length = 0
    ensureUserThrows = null
  })

  const shapes: [string, string, string][] = [
    ["entra oid", ENTRA_ISSUER, ENTRA_OID],
    ["keycloak sub", "https://keycloak.example.com/realms/ellmgate", KEYCLOAK_SUB],
    ["okta sub", OKTA_ISSUER, OKTA_SUB],
    ["auth0 sub", "https://example.au.auth0.com/", AUTH0_SUB],
    ["google sub", "https://accounts.google.com", GOOGLE_SUB],
  ]

  for (const [label, issuer, subject] of shapes) {
    it(`resolves an existing user for ${label}`, async () => {
      seedIdpUser(TENANT_ID, subject, { id: VICTIM_DB_ID })

      const resolved = await resolvePrincipalForGateway(
        {
          issuer,
          tenantId: TENANT_ID,
          subject,
          email: "person@example.com",
          displayName: "Person",
          groups: [],
          allowJitProvisioning: false,
        },
        localIssuerConfig,
      )

      expect(resolved.userId).toBe(VICTIM_DB_ID)
      expect(resolved.enabled).toBe(true)
    })

    it(`provisions just in time for a first-seen ${label}`, async () => {
      const resolved = await resolvePrincipalForGateway(
        {
          issuer,
          tenantId: TENANT_ID,
          subject,
          email: "person@example.com",
          displayName: "Person",
          groups: ["engineering"],
          allowJitProvisioning: true,
        },
        localIssuerConfig,
      )

      expect(resolved.userId).toBe(`provisioned-${subject}`)
      expect(resolved.provisioned).toBe(true)
      expect(ensureUserCalls).toHaveLength(1)
      expect(ensureUserCalls[0]?.userId).toBe(subject)
    })
  }
})

describe("resolvePrincipalForGateway — the local issuer", () => {
  beforeEach(() => {
    usersByDbId.clear()
    usersByIdpSubject.clear()
    ensureUserCalls.length = 0
    ensureUserThrows = null
  })

  it("treats the subject as a userTable.id for the local issuer only", async () => {
    seedDbUser({ id: VICTIM_DB_ID, enabled: true, tenantId: TENANT_ID })

    const resolved = await resolvePrincipalForGateway(
      {
        issuer: LOCAL_ISSUER,
        tenantId: TENANT_ID,
        subject: VICTIM_DB_ID,
        email: "person@example.com",
        displayName: "Person",
        groups: [],
        allowJitProvisioning: true,
      },
      localIssuerConfig,
    )

    expect(resolved.userId).toBe(VICTIM_DB_ID)
    expect(resolved.lookup).toBe(LOOKUP_BY_PRIMARY_KEY)
    expect(ensureUserCalls).toHaveLength(0)
  })

  it("never provisions a locally issued subject that does not already exist", async () => {
    await expect(
      resolvePrincipalForGateway(
        {
          issuer: LOCAL_ISSUER,
          tenantId: TENANT_ID,
          subject: VICTIM_DB_ID,
          email: "person@example.com",
          displayName: "Person",
          groups: [],
          allowJitProvisioning: true,
        },
        localIssuerConfig,
      ),
    ).rejects.toMatchObject({ status: 404 })
    expect(ensureUserCalls).toHaveLength(0)
  })

  it("refuses a non-UUID subject from the local issuer", async () => {
    await expect(
      resolvePrincipalForGateway(
        {
          issuer: LOCAL_ISSUER,
          tenantId: TENANT_ID,
          subject: OKTA_SUB,
          email: "person@example.com",
          displayName: "Person",
          groups: [],
          allowJitProvisioning: true,
        },
        localIssuerConfig,
      ),
    ).rejects.toMatchObject({ status: 400 })
  })

  it("compares the local issuer exactly, ignoring only a trailing slash", async () => {
    seedDbUser({ id: VICTIM_DB_ID, enabled: true, tenantId: TENANT_ID })

    const resolved = await resolvePrincipalForGateway(
      {
        issuer: `${LOCAL_ISSUER}/`,
        tenantId: TENANT_ID,
        subject: VICTIM_DB_ID,
        email: "person@example.com",
        displayName: "Person",
        groups: [],
        allowJitProvisioning: false,
      },
      localIssuerConfig,
    )
    expect(resolved.lookup).toBe(LOOKUP_BY_PRIMARY_KEY)

    await expect(
      resolvePrincipalForGateway(
        {
          issuer: `${LOCAL_ISSUER}.evil.example.com`,
          tenantId: TENANT_ID,
          subject: VICTIM_DB_ID,
          email: "person@example.com",
          displayName: "Person",
          groups: [],
          allowJitProvisioning: false,
        },
        localIssuerConfig,
      ),
    ).rejects.toMatchObject({ status: 404 })
  })
})

describe("resolvePrincipalForGateway — failure modes", () => {
  beforeEach(() => {
    usersByDbId.clear()
    usersByIdpSubject.clear()
    ensureUserCalls.length = 0
    ensureUserThrows = null
  })

  it("returns 403 for a disabled user", async () => {
    seedIdpUser(TENANT_ID, OKTA_SUB, { id: VICTIM_DB_ID, enabled: false })

    await expect(
      resolvePrincipalForGateway(
        {
          issuer: OKTA_ISSUER,
          tenantId: TENANT_ID,
          subject: OKTA_SUB,
          email: "person@example.com",
          displayName: "Person",
          groups: [],
          allowJitProvisioning: false,
        },
        localIssuerConfig,
      ),
    ).rejects.toMatchObject({ status: 403 })
  })

  it("returns 404 when JIT provisioning is disabled and the subject is unknown", async () => {
    await expect(
      resolvePrincipalForGateway(
        {
          issuer: OKTA_ISSUER,
          tenantId: TENANT_ID,
          subject: OKTA_SUB,
          email: "person@example.com",
          displayName: "Person",
          groups: [],
          allowJitProvisioning: false,
        },
        localIssuerConfig,
      ),
    ).rejects.toMatchObject({ status: 404 })
    expect(ensureUserCalls).toHaveLength(0)
  })

  it("surfaces a provisioning failure as 409 rather than swallowing it", async () => {
    ensureUserThrows = new Error("duplicate key value violates unique constraint")

    await expect(
      resolvePrincipalForGateway(
        {
          issuer: OKTA_ISSUER,
          tenantId: TENANT_ID,
          subject: OKTA_SUB,
          email: "recycled@example.com",
          displayName: "Person",
          groups: [],
          allowJitProvisioning: true,
        },
        localIssuerConfig,
      ),
    ).rejects.toMatchObject({ status: 409 })
  })

  it("rejects a blank subject", async () => {
    await expect(
      resolvePrincipalForGateway(
        {
          issuer: OKTA_ISSUER,
          tenantId: TENANT_ID,
          subject: "   ",
          email: "person@example.com",
          displayName: "Person",
          groups: [],
          allowJitProvisioning: true,
        },
        localIssuerConfig,
      ),
    ).rejects.toMatchObject({ status: 400 })
  })

  it("does not return a user belonging to a foreign tenant", async () => {
    seedIdpUser(FOREIGN_TENANT_ID, OKTA_SUB, { id: VICTIM_DB_ID, tenantId: FOREIGN_TENANT_ID })

    await expect(
      resolvePrincipalForGateway(
        {
          issuer: OKTA_ISSUER,
          tenantId: TENANT_ID,
          subject: OKTA_SUB,
          email: "person@example.com",
          displayName: "Person",
          groups: [],
          allowJitProvisioning: false,
        },
        localIssuerConfig,
      ),
    ).rejects.toMatchObject({ status: 404 })
  })
})
