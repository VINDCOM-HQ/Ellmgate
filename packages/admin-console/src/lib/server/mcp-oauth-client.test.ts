import { beforeEach, describe, expect, mock, test } from "bun:test"
import { mockAuditSigningKey } from "#lib/server/audit-signing.test-support.ts"

mockAuditSigningKey()

const TENANT = "11110000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "22220000-0000-4000-8000-000000000002"
const CLIENT_ID = "11110000-0000-4000-8000-0000000000f1"

type Row = Record<string, unknown>

let clientRows: Row[] = []

mock.module("#db", () => ({
  db: () => ({
    select() {
      const builder = {
        from: () => builder,
        where: () => builder,
        then(resolve: (rows: Row[]) => unknown) {
          return Promise.resolve(resolve(clientRows.map((row) => ({ ...row }))))
        },
      }
      return builder
    },
  }),
}))

mock.module("#schema", () => ({
  mcpOauthClientTable: { tenantId: "tenantId", id: "id" },
  mcpServerTable: { tenantId: "tenantId", id: "id", name: "name", slug: "slug" },
}))

mock.module("drizzle-orm", () => ({ eq: (col: unknown, val: unknown) => ({ col, val }) }))

mock.module("./secret-fields", () => ({
  encryptTenantField: async (value: unknown) => JSON.stringify(value),
  readTenantField: async (enc: string | null) => (enc ? JSON.parse(enc) : null),
}))

const {
  assertOauthClientPresentForPerUser,
  assertUsableOauthClient,
  isMcpOauthClientUsable,
  openMcpOauthClientSecret,
  openMcpOauthRegistrationAccessToken,
  sealMcpOauthClientSecret,
  sealMcpOauthRegistrationAccessToken,
  summariseMcpOauthClient,
} = await import("./mcp-oauth-client")

function row(overrides: Row = {}): Row {
  return {
    id: CLIENT_ID,
    tenantId: TENANT,
    label: "Atlassian",
    issuer: "https://mcp.atlassian.com",
    registrationMode: "pre_registered",
    clientId: "abc123",
    cimdDocumentUrl: null,
    enabled: true,
    ...overrides,
  }
}

async function status(overrides: Row = {}): Promise<number> {
  clientRows = [row(overrides)]
  try {
    await assertUsableOauthClient(CLIENT_ID, TENANT)
    return 200
  } catch (error) {
    return (error as { status?: number }).status ?? 500
  }
}

beforeEach(() => {
  clientRows = [row()]
})

describe("isMcpOauthClientUsable — validates per registration mode, not one shape for all", () => {
  test("a dcr client with no client id is usable, because the gateway registers it on first use", () => {
    expect(isMcpOauthClientUsable(row({ registrationMode: "dcr", clientId: "" }))).toBe(true)
  })

  test("a cimd client is usable on its document url alone, with no client id of its own", () => {
    expect(
      isMcpOauthClientUsable(
        row({ registrationMode: "cimd", clientId: "", cimdDocumentUrl: "https://gw.example/mcp/oauth/client" }),
      ),
    ).toBe(true)
  })

  test("a cimd client with no document url is not usable", () => {
    expect(isMcpOauthClientUsable(row({ registrationMode: "cimd", clientId: "", cimdDocumentUrl: null }))).toBe(false)
  })

  test("a pre-registered client still needs its pasted client id", () => {
    expect(isMcpOauthClientUsable(row({ clientId: "   " }))).toBe(false)
    expect(isMcpOauthClientUsable(row({ clientId: "abc123" }))).toBe(true)
  })

  test("an unrecognised registration mode is judged as pre-registered, matching the column default", () => {
    expect(isMcpOauthClientUsable(row({ registrationMode: "sideways", clientId: "" }))).toBe(false)
    expect(isMcpOauthClientUsable(row({ registrationMode: undefined, clientId: "" }))).toBe(false)
  })

  test("a disabled client is never usable, whatever its mode", () => {
    for (const registrationMode of ["pre_registered", "cimd", "dcr"]) {
      expect(
        isMcpOauthClientUsable(
          row({ registrationMode, enabled: false, cimdDocumentUrl: "https://gw.example/mcp/oauth/client" }),
        ),
      ).toBe(false)
    }
  })
})

describe("assertUsableOauthClient", () => {
  test("accepts a dcr client that carries no client id at all", async () => {
    expect(await status({ registrationMode: "dcr", clientId: "" })).toBe(200)
  })

  test("accepts a cimd client that carries only its document url", async () => {
    expect(
      await status({
        registrationMode: "cimd",
        clientId: "",
        cimdDocumentUrl: "https://gw.example/mcp/oauth/client",
      }),
    ).toBe(200)
  })

  test("422 for a cimd client with no hosted document url", async () => {
    expect(await status({ registrationMode: "cimd", clientId: "", cimdDocumentUrl: null })).toBe(422)
  })

  test("422 for a pre-registered client with no pasted client id", async () => {
    expect(await status({ clientId: "" })).toBe(422)
  })

  test("422 for a disabled client", async () => {
    expect(await status({ enabled: false })).toBe(422)
  })

  test("404 for a client belonging to another tenant", async () => {
    clientRows = [row({ tenantId: FOREIGN_TENANT })]
    let status404 = 0
    try {
      await assertUsableOauthClient(CLIENT_ID, FOREIGN_TENANT)
    } catch (error) {
      status404 = (error as { status?: number }).status ?? 0
    }
    expect(status404).toBe(0)

    clientRows = []
    try {
      await assertUsableOauthClient(CLIENT_ID, TENANT)
    } catch (error) {
      expect((error as { status?: number }).status).toBe(404)
    }
  })

  test("the refusal names the mode's own missing piece rather than a pasted client id", async () => {
    clientRows = [row({ registrationMode: "cimd", clientId: "", cimdDocumentUrl: null })]
    try {
      await assertUsableOauthClient(CLIENT_ID, TENANT)
      throw new Error("expected a refusal")
    } catch (error) {
      const message = (error as Error).message
      expect(message).toContain("metadata document")
      expect(message).not.toContain("paste")
    }
  })
})

describe("assertOauthClientPresentForPerUser", () => {
  test("passes through every mode that is not per-user OAuth", () => {
    for (const mode of ["none", "tenant_shared"]) {
      expect(() => assertOauthClientPresentForPerUser(mode, null)).not.toThrow()
    }
  })

  test("passes when a client is linked", () => {
    expect(() => assertOauthClientPresentForPerUser("per_user_oauth", CLIENT_ID)).not.toThrow()
  })

  test("no longer tells the admin to paste a client id and secret, which is now the last resort", () => {
    try {
      assertOauthClientPresentForPerUser("per_user_oauth", null)
      throw new Error("expected a refusal")
    } catch (error) {
      const message = (error as Error).message
      expect(message).not.toContain("pasted client id")
      expect((error as { code?: string }).code).toBe("mcp_oauth_client_required")
    }
  })
})

describe("summariseMcpOauthClient — the shape the console lists and links", () => {
  test("never carries the client id, the secret or its ciphertext", () => {
    const summary = summariseMcpOauthClient(row({ clientSecretEnc: "enc:v1:secret" }))
    expect(JSON.stringify(summary)).not.toContain("abc123")
    expect(JSON.stringify(summary)).not.toContain("enc:v1:secret")
    expect(Object.keys(summary).sort()).toEqual([
      "enabled",
      "id",
      "issuer",
      "label",
      "registered",
      "registrationMode",
      "usable",
    ])
  })

  test("marks a dcr row usable so the console can offer it", () => {
    expect(summariseMcpOauthClient(row({ registrationMode: "dcr", clientId: "" })).usable).toBe(true)
  })
})

describe("the registration access token is sealed the way the client secret is", () => {
  test("seals a token to ciphertext that is not the token", async () => {
    const sealed = await sealMcpOauthRegistrationAccessToken("rat-do-not-log-me", TENANT)
    expect(sealed).not.toBe("rat-do-not-log-me")
    expect(sealed).toContain("registrationAccessToken")
  })

  test("round-trips through seal and open", async () => {
    const sealed = await sealMcpOauthRegistrationAccessToken("rat-do-not-log-me", TENANT)
    expect(await openMcpOauthRegistrationAccessToken(sealed, TENANT)).toBe("rat-do-not-log-me")
  })

  test("refuses an empty or oversized token rather than storing rubbish", async () => {
    for (const token of ["", "r".repeat(4097)]) {
      let refused = false
      try {
        await sealMcpOauthRegistrationAccessToken(token, TENANT)
      } catch (error) {
        refused = true
        expect((error as { status?: number }).status).toBe(400)
        if (token.length > 0) expect((error as Error).message).not.toContain(token.slice(0, 20))
      }
      expect(refused).toBe(true)
    }
  })

  test("opens nothing for an absent, unreadable or wrongly shaped ciphertext", async () => {
    expect(await openMcpOauthRegistrationAccessToken(null, TENANT)).toBeNull()
    expect(await openMcpOauthRegistrationAccessToken("", TENANT)).toBeNull()
    expect(await openMcpOauthRegistrationAccessToken("not-json", TENANT)).toBeNull()
    expect(await openMcpOauthRegistrationAccessToken(JSON.stringify({ clientSecret: "x" }), TENANT)).toBeNull()
  })

  test("a client secret ciphertext does not open as a registration access token, or the reverse", async () => {
    const secret = await sealMcpOauthClientSecret("issued-secret", TENANT)
    expect(await openMcpOauthRegistrationAccessToken(secret, TENANT)).toBeNull()
    const token = await sealMcpOauthRegistrationAccessToken("rat-do-not-log-me", TENANT)
    expect(await openMcpOauthClientSecret(token, TENANT)).toBeNull()
  })
})

describe("summariseMcpOauthClient — whether a dcr client has been registered yet", () => {
  test("a dcr row with no client id is usable but not yet registered", () => {
    const summary = summariseMcpOauthClient(row({ registrationMode: "dcr", clientId: "" }))
    expect(summary).toMatchObject({ usable: true, registered: false })
  })

  test("a dcr row the console registered eagerly is registered", () => {
    expect(summariseMcpOauthClient(row({ registrationMode: "dcr", clientId: "issued-client" })).registered).toBe(true)
  })

  test("a pre-registered and a cimd row are registered by virtue of carrying an identity", () => {
    expect(summariseMcpOauthClient(row()).registered).toBe(true)
    expect(
      summariseMcpOauthClient(
        row({ registrationMode: "cimd", clientId: "https://gw.example/c", cimdDocumentUrl: "https://gw.example/c" }),
      ).registered,
    ).toBe(true)
  })

  test("never carries the registration access token or its ciphertext", () => {
    const summary = summariseMcpOauthClient(
      row({ registrationAccessTokenEnc: "enc:v1:rat", registrationClientUri: "https://issuer.example/register/c" }),
    )
    expect(JSON.stringify(summary)).not.toContain("enc:v1:rat")
    expect(JSON.stringify(summary)).not.toContain("registrationAccessToken")
  })
})
