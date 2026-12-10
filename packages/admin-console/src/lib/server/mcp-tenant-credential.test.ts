import { describe, expect, mock, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const TENANT = "11110000-0000-4000-8000-000000000001"
const ACTOR = "11110000-0000-4000-8000-0000000000c1"
const SECRET = "sk-live-unit-test-credential-9f21"

mock.module("#lib/server/secret-fields.ts", () => ({
  encryptTenantField: async (value: unknown) => `enc:${JSON.stringify(value)}`,
  readTenantField: async (enc: string | null, _tenantId: string, fallback: unknown) => {
    if (typeof enc === "string" && enc.startsWith("enc:")) return JSON.parse(enc.slice(4))
    return fallback
  },
}))

const { buildTenantCredentialColumns, clearTenantCredentialColumns, assertTenantCredentialAllowed } = await import(
  "./mcp-tenant-credential"
)
const { describeTenantCredential, resolveTenantCredentialHeader } = await import("./mcp-tenant-credential-read")

const writeContext = { tenantId: TENANT, userId: ACTOR, credentialMode: "tenant_shared" }

describe("write side", () => {
  test("an omitted credential produces no column writes at all", async () => {
    expect(await buildTenantCredentialColumns(undefined, writeContext)).toEqual({})
  })

  test("a value is encrypted before it is handed to the row, never stored raw", async () => {
    const columns = await buildTenantCredentialColumns(
      { value: SECRET, headerName: "Authorization", scheme: "Bearer" },
      writeContext,
    )
    expect(columns.tenantCredentialEnc).toBe(`enc:${JSON.stringify({ value: SECRET })}`)
    expect(columns.tenantCredentialUpdatedBy).toBe(ACTOR)
    expect(JSON.stringify(columns)).not.toContain(`"${SECRET}"`)
  })

  test("null clears the ciphertext and stamps the actor", () => {
    const cleared = clearTenantCredentialColumns(ACTOR)
    expect(cleared.tenantCredentialEnc).toBeNull()
    expect(cleared.tenantCredentialUpdatedBy).toBe(ACTOR)
  })

  test("storing a credential outside tenant_shared is refused with a 422 that names no value", async () => {
    expect(() => assertTenantCredentialAllowed("per_user_oauth")).toThrow()
    try {
      await buildTenantCredentialColumns(
        { value: SECRET, headerName: "Authorization", scheme: "Bearer" },
        {
          ...writeContext,
          credentialMode: "none",
        },
      )
      throw new Error("expected a refusal")
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      expect(message).toContain("tenant_shared")
      expect(message).not.toContain(SECRET)
    }
  })
})

describe("read side", () => {
  const row = {
    credentialMode: "tenant_shared",
    tenantCredentialEnc: `enc:${JSON.stringify({ value: SECRET })}`,
    tenantCredentialHeader: "Authorization",
    tenantCredentialScheme: "Bearer",
  }

  test("the header is built from the stored scheme and value", async () => {
    expect(await resolveTenantCredentialHeader(row, TENANT)).toEqual({ Authorization: `Bearer ${SECRET}` })
  })

  test("a value that already carries the scheme is not double-prefixed", async () => {
    const prefixed = { ...row, tenantCredentialEnc: `enc:${JSON.stringify({ value: `Bearer ${SECRET}` })}` }
    expect(await resolveTenantCredentialHeader(prefixed, TENANT)).toEqual({ Authorization: `Bearer ${SECRET}` })
  })

  test("a blank scheme yields the bare value", async () => {
    const bare = { ...row, tenantCredentialHeader: "X-Api-Key", tenantCredentialScheme: "" }
    expect(await resolveTenantCredentialHeader(bare, TENANT)).toEqual({ "X-Api-Key": SECRET })
  })

  test("no credential is resolved for any mode other than tenant_shared", async () => {
    for (const credentialMode of ["none", "per_user_oauth", "ema", "identity_forward"]) {
      expect(await resolveTenantCredentialHeader({ ...row, credentialMode }, TENANT)).toEqual({})
    }
  })

  test("an absent or blank ciphertext resolves to no header", async () => {
    expect(await resolveTenantCredentialHeader({ ...row, tenantCredentialEnc: null }, TENANT)).toEqual({})
    const blank = { ...row, tenantCredentialEnc: `enc:${JSON.stringify({ value: "   " })}` }
    expect(await resolveTenantCredentialHeader(blank, TENANT)).toEqual({})
  })

  test("the presence view reports presence without exposing ciphertext or length", () => {
    const view = describeTenantCredential({
      tenantCredentialEnc: `enc:${JSON.stringify({ value: SECRET })}`,
      tenantCredentialHeader: "Authorization",
      tenantCredentialScheme: "Bearer",
      tenantCredentialUpdatedAt: new Date("2026-01-02T03:04:05.000Z"),
    })
    expect(view).toEqual({
      hasTenantCredential: true,
      tenantCredentialHeader: "Authorization",
      tenantCredentialScheme: "Bearer",
      tenantCredentialUpdatedAt: "2026-01-02T03:04:05.000Z",
    })
    expect(JSON.stringify(view)).not.toContain(SECRET)
    expect(JSON.stringify(view)).not.toContain("enc:")
  })
})

describe("structural: no source path can log or serialise the credential", () => {
  const root = join(import.meta.dir, "../../..")
  const sources = [
    "src/lib/server/mcp-tenant-credential.ts",
    "src/lib/server/mcp-tenant-credential-read.ts",
    "src/lib/server/mcp-utils.ts",
    "src/routes/api/v1/mcp-servers/+server.ts",
    "src/routes/api/v1/mcp-servers/[id]/+server.ts",
    "src/routes/api/v1/mcp-connection-tests/+server.ts",
    "src/routes/internal/v1/gateway/mcp-servers/resolutions/+server.ts",
  ].map((relative) => ({ name: relative, text: readFileSync(join(root, relative), "utf8") }))

  test("the source set is actually loaded, so the scans below are not vacuous", () => {
    expect(sources).toHaveLength(7)
    for (const source of sources) expect(source.text.length).toBeGreaterThan(0)
  })

  test("no console or logger call anywhere in the credential path takes the decrypted value", () => {
    const emitters = /\b(?:console\.(?:log|info|warn|error|debug)|logger\.(?:info|warn|error|debug|trace))\s*\(/
    for (const source of sources) {
      const lines = source.text.split("\n")
      for (const [index, line] of lines.entries()) {
        if (!emitters.test(line)) continue
        const statement = lines.slice(index, index + 6).join(" ")
        for (const needle of ["tenantCredential", "credentialValue", "envelope.value", "input.value"]) {
          expect(`${source.name}:${index + 1} ${statement}`).not.toContain(needle)
        }
      }
    }
  })

  test("the audit details on the write paths record an action word, never the credential", () => {
    for (const relative of [
      "src/routes/api/v1/mcp-servers/+server.ts",
      "src/routes/api/v1/mcp-servers/[id]/+server.ts",
    ]) {
      const text = sources.find((source) => source.name === relative)?.text ?? ""
      const auditBlocks = text.split("recordConsoleChange(").slice(1)
      expect(auditBlocks.length).toBeGreaterThan(0)
      for (const block of auditBlocks) {
        const body = block.slice(0, block.indexOf("})"))
        expect(body).not.toContain("tenantCredential.value")
        expect(body).not.toContain("tenantCredentialEnc")
      }
    }
  })

  test("only the write module may import the encryptor, and only the read module the decryptor", () => {
    const write = sources.find((source) => source.name === "src/lib/server/mcp-tenant-credential.ts")?.text ?? ""
    const read = sources.find((source) => source.name === "src/lib/server/mcp-tenant-credential-read.ts")?.text ?? ""
    expect(write).toContain("encryptTenantField")
    expect(write).not.toContain("readTenantField")
    expect(read).toContain("readTenantField")
    expect(read).not.toContain("encryptTenantField")
  })

  test("maskSecrets strips the ciphertext column rather than masking it", () => {
    const utils = sources.find((source) => source.name === "src/lib/server/mcp-utils.ts")?.text ?? ""
    expect(utils).toContain(
      "const { secretsEnc, headersEnc, tenantCredentialEnc: _tenantCredentialEnc, ...rest } = server",
    )
    expect(utils).toContain("describeTenantCredential")
  })
})
