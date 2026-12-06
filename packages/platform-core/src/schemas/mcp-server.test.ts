import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { ApiError } from "../http/api-error"
import {
  MCP_CREDENTIAL_MODES,
  MCP_CREDENTIAL_MODE_UNAVAILABLE_CODE,
  MCP_IMPLEMENTED_CREDENTIAL_MODES,
  ManagedMcpServer,
  MCP_TENANT_CREDENTIAL_DEFAULT_HEADER,
  MCP_TENANT_CREDENTIAL_DEFAULT_SCHEME,
  MCP_TENANT_CREDENTIAL_MAX_LENGTH,
  MCP_TENANT_CREDENTIAL_MODE,
  McpCredentialModeSchema,
  McpServerControlPlane,
  buildMcpTenantCredentialHeaderValue,
  assertImplementedMcpCredentialMode,
  isImplementedMcpCredentialMode,
  unimplementedMcpCredentialModes,
} from "./mcp-server"

const baseInfo = {
  id: "00000000-0000-4000-8000-000000000001",
  tenantId: "00000000-0000-4000-8000-0000000000aa",
  name: "github",
  url: "https://api.githubcopilot.com/mcp/",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
}

describe("ManagedMcpServer type enum collapse", () => {
  it("accepts remote on Info", () => {
    const result = ManagedMcpServer.Info.safeParse({ ...baseInfo, type: "remote" })
    expect(result.success).toBe(true)
  })

  it("rejects local and sse on Info", () => {
    expect(ManagedMcpServer.Info.safeParse({ ...baseInfo, type: "local" }).success).toBe(false)
    expect(ManagedMcpServer.Info.safeParse({ ...baseInfo, type: "sse" }).success).toBe(false)
  })

  it("rejects local and sse on Create", () => {
    expect(ManagedMcpServer.Create.safeParse({ name: "github", type: "local" }).success).toBe(false)
    expect(ManagedMcpServer.Create.safeParse({ name: "github", type: "sse" }).success).toBe(false)
  })

  it("rejects local and sse on Managed", () => {
    const managed = {
      id: baseInfo.id,
      name: "github",
    }
    expect(ManagedMcpServer.Managed.safeParse({ ...managed, type: "local" }).success).toBe(false)
    expect(ManagedMcpServer.Managed.safeParse({ ...managed, type: "sse" }).success).toBe(false)
    expect(ManagedMcpServer.Managed.safeParse({ ...managed, type: "remote" }).success).toBe(true)
  })

  it("defaults to remote on Info and Create, because there is no other transport left", () => {
    const info = ManagedMcpServer.Info.parse(baseInfo)
    expect(info.type).toBe("remote")
    const create = ManagedMcpServer.Create.parse({ name: "github" })
    expect(create.type).toBe("remote")
  })

  it("carries the type through toManaged unchanged", () => {
    const managed = ManagedMcpServer.toManaged(ManagedMcpServer.Info.parse({ ...baseInfo, type: "remote" }))
    expect(managed.type).toBe("remote")
  })

  it("still carries no secret material in the managed wire shape", () => {
    const managed = ManagedMcpServer.toManaged(
      ManagedMcpServer.Info.parse({
        ...baseInfo,
        type: "remote",
        secrets: { TOKEN: "super-secret" },
        headers: { Authorization: "Bearer super-secret" },
      }),
    )
    expect(JSON.stringify(managed)).not.toContain("super-secret")
    expect(managed).toEqual({
      id: baseInfo.id,
      name: baseInfo.name,
      type: "remote",
      url: baseInfo.url,
    })
  })
})

describe("MCP credential-mode gate", () => {
  const DB_VALID_MODES: readonly string[] = ["none", "tenant_shared", "per_user_oauth", "ema", "identity_forward"]

  it("keeps every mode the database CHECK permits, so enabling one later needs no migration", () => {
    expect([...MCP_CREDENTIAL_MODES] as readonly string[]).toEqual(DB_VALID_MODES)
  })

  it("gates the selectable set to the modes whose mechanics exist", () => {
    expect([...MCP_IMPLEMENTED_CREDENTIAL_MODES]).toEqual(["none", "tenant_shared", "per_user_oauth"])
  })

  it("treats ema and identity_forward as not yet implemented (RFC 8693 token exchange not supported)", () => {
    expect(isImplementedMcpCredentialMode("ema")).toBe(false)
    expect(isImplementedMcpCredentialMode("identity_forward")).toBe(false)
  })

  it("derives the unavailable set from the constant rather than restating it", () => {
    const derived = MCP_CREDENTIAL_MODES.filter((mode) => !MCP_IMPLEMENTED_CREDENTIAL_MODES.includes(mode as never))
    expect([...unimplementedMcpCredentialModes()]).toEqual(derived)
  })

  it("answers isImplemented for every mode exactly as the constant says", () => {
    for (const mode of MCP_CREDENTIAL_MODES) {
      expect(isImplementedMcpCredentialMode(mode)).toBe(MCP_IMPLEMENTED_CREDENTIAL_MODES.includes(mode as never))
    }
  })

  it("rejects a value that is not a credential mode at all", () => {
    expect(isImplementedMcpCredentialMode("root")).toBe(false)
    expect(isImplementedMcpCredentialMode("")).toBe(false)
  })

  it("throws a typed 422 naming the mode for every unimplemented mode", () => {
    for (const mode of unimplementedMcpCredentialModes()) {
      let thrown: unknown
      try {
        assertImplementedMcpCredentialMode(mode)
      } catch (error) {
        thrown = error
      }
      expect(thrown).toBeInstanceOf(ApiError)
      const apiError = thrown as ApiError
      expect(apiError.status).toBe(422)
      expect(apiError.code).toBe(MCP_CREDENTIAL_MODE_UNAVAILABLE_CODE)
      expect(apiError.message).toBe("This credential mode is not available yet")
      expect(apiError.details).toEqual({ mode, allowedModes: [...MCP_IMPLEMENTED_CREDENTIAL_MODES] })
    }
  })

  it("passes every implemented mode through untouched", () => {
    for (const mode of MCP_IMPLEMENTED_CREDENTIAL_MODES) {
      expect(() => assertImplementedMcpCredentialMode(mode)).not.toThrow()
    }
  })

  it("parses every database-valid mode, so a stored ema row still reads back", () => {
    for (const mode of MCP_CREDENTIAL_MODES) {
      expect(McpCredentialModeSchema.safeParse(mode).success).toBe(true)
    }
    expect(McpCredentialModeSchema.safeParse("root").success).toBe(false)
  })

  it("names the unimplemented modes in exactly one place in the module source", () => {
    const source = readFileSync(new URL("./mcp-server.ts", import.meta.url), "utf8")
    for (const mode of ["ema", "identity_forward"]) {
      const occurrences = source.split(`"${mode}"`).length - 1
      expect(occurrences).toBe(1)
    }
    expect(source).toContain("MCP_IMPLEMENTED_CREDENTIAL_MODES")
  })
})

describe("McpServerControlPlane request contract", () => {
  it("no longer demands an OAuth client for per_user_oauth, because the console registers one on save", () => {
    const missing = McpServerControlPlane.Create.safeParse({
      name: "atlassian",
      url: "https://mcp.atlassian.invalid/mcp",
      credentialMode: "per_user_oauth",
    })
    expect(missing.success).toBe(true)

    const present = McpServerControlPlane.Create.safeParse({
      name: "salesforce",
      url: "https://mcp.salesforce.invalid/mcp",
      credentialMode: "per_user_oauth",
      oauthClientId: "00000000-0000-4000-8000-0000000000f1",
    })
    expect(present.success).toBe(true)
  })

  it("still refuses an oauthClientId that is not a uuid, whatever the credential mode", () => {
    const parsed = McpServerControlPlane.Create.safeParse({
      name: "salesforce",
      url: "https://mcp.salesforce.invalid/mcp",
      credentialMode: "per_user_oauth",
      oauthClientId: "not-a-uuid",
    })
    expect(parsed.success).toBe(false)
  })

  it("does not demand an OAuth client for the credential modes that have none", () => {
    for (const credentialMode of ["none", "tenant_shared", "per_user_oauth"]) {
      const parsed = McpServerControlPlane.Create.safeParse({
        name: `srv-${credentialMode}`,
        url: "https://mcp.example.invalid/mcp",
        credentialMode,
      })
      expect(parsed.success).toBe(true)
    }
  })

  it("keeps slug off the update shape, because the database makes it immutable", () => {
    const parsed = McpServerControlPlane.Update.safeParse({ slug: "renamed" })
    expect(parsed.success).toBe(false)
  })

  it("rejects a slug the database trigger would not accept", () => {
    for (const slug of ["Bad Slug", "-leading", "a".repeat(65), "slug_underscore"]) {
      const parsed = McpServerControlPlane.Create.safeParse({
        name: "srv",
        url: "https://mcp.example.invalid/mcp",
        slug,
      })
      expect(parsed.success).toBe(false)
    }
    expect(
      McpServerControlPlane.Create.safeParse({ name: "srv", url: "https://mcp.example.invalid/mcp", slug: "github" })
        .success,
    ).toBe(true)
  })

  it("refuses a non-https endpoint and an unknown field", () => {
    expect(McpServerControlPlane.Create.safeParse({ name: "srv", url: "http://mcp.example.invalid/mcp" }).success).toBe(
      false,
    )
    expect(
      McpServerControlPlane.Create.safeParse({
        name: "srv",
        url: "https://mcp.example.invalid/mcp",
        approvedBy: "00000000-0000-4000-8000-0000000000f1",
      }).success,
    ).toBe(false)
  })

  it("still parses ema at the schema layer so the 422 can name it", () => {
    const parsed = McpServerControlPlane.Create.safeParse({
      name: "srv",
      url: "https://mcp.example.invalid/mcp",
      credentialMode: "ema",
    })
    expect(parsed.success).toBe(true)
  })
})

describe("McpServerControlPlane stdio decommission", () => {
  const base = { name: "srv", url: "https://mcp.example.invalid/mcp" }

  it("accepts the console form's empty command and args, so the existing form keeps working", () => {
    expect(McpServerControlPlane.Create.safeParse({ ...base, command: [], args: [] }).success).toBe(true)
    expect(McpServerControlPlane.Update.safeParse({ command: [], args: [] }).success).toBe(true)
  })

  it("refuses any populated command or args, because stdio is decommissioned", () => {
    expect(McpServerControlPlane.Create.safeParse({ ...base, command: ["npx"] }).success).toBe(false)
    expect(McpServerControlPlane.Create.safeParse({ ...base, args: ["-y"] }).success).toBe(false)
    expect(McpServerControlPlane.Update.safeParse({ command: ["npx"] }).success).toBe(false)
  })
})

describe("McpServerControlPlane tenant-shared credential", () => {
  const base = { name: "srv", url: "https://mcp.example.invalid/mcp" }
  const SECRET = "sk-live-schema-test-4c81"
  const CRLF = String.fromCharCode(13, 10)
  const LF = String.fromCharCode(10)

  it("accepts a credential alongside the tenant_shared mode it belongs to", () => {
    const parsed = McpServerControlPlane.Create.safeParse({
      ...base,
      credentialMode: "tenant_shared",
      tenantCredential: { value: SECRET },
    })
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(parsed.data.tenantCredential?.headerName).toBe(MCP_TENANT_CREDENTIAL_DEFAULT_HEADER)
      expect(parsed.data.tenantCredential?.scheme).toBe(MCP_TENANT_CREDENTIAL_DEFAULT_SCHEME)
    }
  })

  it("refuses a credential on any other credential mode", () => {
    for (const credentialMode of ["none", "per_user_oauth", "ema", "identity_forward"]) {
      const parsed = McpServerControlPlane.Create.safeParse({
        ...base,
        credentialMode,
        ...(credentialMode === "per_user_oauth" ? { oauthClientId: "00000000-0000-4000-8000-0000000000f1" } : {}),
        tenantCredential: { value: SECRET },
      })
      expect(parsed.success).toBe(false)
    }
  })

  it("treats an explicit null as a clear, which is legal in any mode", () => {
    expect(McpServerControlPlane.Update.safeParse({ tenantCredential: null }).success).toBe(true)
    expect(McpServerControlPlane.Update.safeParse({ credentialMode: "none", tenantCredential: null }).success).toBe(
      true,
    )
  })

  it("refuses header injection, control characters and blank values", () => {
    for (const value of [SECRET + CRLF + "X-Evil: 1", SECRET + LF, "", "   "]) {
      expect(
        McpServerControlPlane.Create.safeParse({
          ...base,
          credentialMode: "tenant_shared",
          tenantCredential: { value },
        }).success,
      ).toBe(false)
    }
  })

  it("refuses a header name or scheme that is not an HTTP token", () => {
    for (const headerName of ["Bad Header", "X-Evil:", "a" + CRLF + "b"]) {
      expect(
        McpServerControlPlane.Create.safeParse({
          ...base,
          credentialMode: "tenant_shared",
          tenantCredential: { value: SECRET, headerName },
        }).success,
      ).toBe(false)
    }
    expect(
      McpServerControlPlane.Create.safeParse({
        ...base,
        credentialMode: "tenant_shared",
        tenantCredential: { value: SECRET, scheme: "Bearer token" },
      }).success,
    ).toBe(false)
  })

  it("caps the credential length", () => {
    const tooLong = "z".repeat(MCP_TENANT_CREDENTIAL_MAX_LENGTH + 1)
    expect(
      McpServerControlPlane.Create.safeParse({
        ...base,
        credentialMode: "tenant_shared",
        tenantCredential: { value: tooLong },
      }).success,
    ).toBe(false)
  })

  it("never surfaces the submitted value in a validation message", () => {
    const parsed = McpServerControlPlane.Create.safeParse({
      ...base,
      credentialMode: "none",
      tenantCredential: { value: SECRET },
    })
    expect(parsed.success).toBe(false)
    if (!parsed.success) {
      const rendered = JSON.stringify(parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`))
      expect(rendered).not.toContain(SECRET)
      expect(rendered).toContain("tenant_shared")
    }
  })

  it("builds a header value without double-prefixing an already-schemed credential", () => {
    expect(buildMcpTenantCredentialHeaderValue("Bearer", SECRET)).toBe(`Bearer ${SECRET}`)
    expect(buildMcpTenantCredentialHeaderValue("Bearer", `Bearer ${SECRET}`)).toBe(`Bearer ${SECRET}`)
    expect(buildMcpTenantCredentialHeaderValue("Bearer", `bearer ${SECRET}`)).toBe(`bearer ${SECRET}`)
    expect(buildMcpTenantCredentialHeaderValue("", SECRET)).toBe(SECRET)
    expect(buildMcpTenantCredentialHeaderValue("  ", ` ${SECRET} `)).toBe(SECRET)
  })

  it("keeps the credential out of every agent-facing and managed shape", () => {
    expect(Object.keys(ManagedMcpServer.Managed.shape)).not.toContain("tenantCredential")
    expect(Object.keys(ManagedMcpServer.Info.shape)).not.toContain("tenantCredential")
    expect(Object.keys(ManagedMcpServer.Create.shape)).not.toContain("tenantCredential")
  })

  it("names tenant_shared as the mode the credential binds to", () => {
    expect(MCP_TENANT_CREDENTIAL_MODE).toBe("tenant_shared")
    expect(MCP_IMPLEMENTED_CREDENTIAL_MODES).toContain(MCP_TENANT_CREDENTIAL_MODE)
  })
})
