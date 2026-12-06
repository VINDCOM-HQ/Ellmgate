import { describe, expect, it } from "bun:test"
import { MCP_SELECTABLE_CREDENTIAL_MODES } from "#lib/mcp-credential-modes.ts"
import { emptyMcpServerForm } from "#lib/mcp-server-presets.ts"
import {
  MCP_CREDENTIAL_DEFAULT_HEADER,
  MCP_CREDENTIAL_DEFAULT_SCHEME,
  MCP_SERVER_FORM_BLOCKER_MESSAGES,
  buildMcpServerPayload,
  describeMcpCredentialBlocker,
  emptyMcpCredentialSelection,
  type McpCredentialSelection,
} from "./mcp-server-form-payload"
import { defaultMcpCallSettingsForm } from "./mcp-call-settings-form"

const OAUTH_CLIENT_ID = "d0000000-0000-1000-8000-000000000004"

function form(overrides: Partial<ReturnType<typeof emptyMcpServerForm>> = {}) {
  return { ...emptyMcpServerForm(), name: "copilot", url: "https://api.githubcopilot.com/mcp", ...overrides }
}

function credential(overrides: Partial<McpCredentialSelection> = {}): McpCredentialSelection {
  return { ...emptyMcpCredentialSelection(), ...overrides }
}

function build(credentialOverrides: Partial<McpCredentialSelection> = {}, editingId: string | null = null) {
  return buildMcpServerPayload({
    form: form(),
    credential: credential(credentialOverrides),
    editingId,
    secretsDirty: false,
    headersDirty: false,
    callSettings: defaultMcpCallSettingsForm(),
  })
}

function payloadOf(result: ReturnType<typeof buildMcpServerPayload>): Record<string, unknown> {
  if (!result.ok) throw new Error(`expected a payload, got blocker ${result.reason}`)
  return result.payload
}

describe("mcp server form payload: authentication method", () => {
  it("persists credentialMode none when no authentication is selected", () => {
    const payload = payloadOf(build({ mode: "none" }))
    expect(payload.credentialMode).toBe("none")
    expect("tenantCredential" in payload).toBe(false)
    expect("oauthClientId" in payload).toBe(false)
  })

  it("persists credentialMode tenant_shared with the key, header and scheme", () => {
    const payload = payloadOf(build({ mode: "tenant_shared", value: " sk-live-123 " }))
    expect(payload.credentialMode).toBe("tenant_shared")
    expect(payload.tenantCredential).toEqual({
      headerName: MCP_CREDENTIAL_DEFAULT_HEADER,
      scheme: MCP_CREDENTIAL_DEFAULT_SCHEME,
      value: "sk-live-123",
    })
  })

  it("persists credentialMode per_user_oauth with the linked OAuth client", () => {
    const payload = payloadOf(build({ mode: "per_user_oauth", oauthClientId: OAUTH_CLIENT_ID }))
    expect(payload.credentialMode).toBe("per_user_oauth")
    expect(payload.oauthClientId).toBe(OAUTH_CLIENT_ID)
    expect("tenantCredential" in payload).toBe(false)
  })

  it("sends credentialMode on every save, so an unchanged mode is still asserted", () => {
    for (const mode of MCP_SELECTABLE_CREDENTIAL_MODES) {
      const result = build({
        mode,
        value: mode === "tenant_shared" ? "sk-live-123" : "",
        oauthClientId: mode === "per_user_oauth" ? OAUTH_CLIENT_ID : null,
      })
      expect(payloadOf(result).credentialMode).toBe(mode)
    }
  })

  it("never sends a tenant credential for a mode that cannot store one", () => {
    for (const mode of MCP_SELECTABLE_CREDENTIAL_MODES) {
      if (mode === "tenant_shared") continue
      const result = build({
        mode,
        value: "sk-live-123",
        storedCredentialPresent: true,
        oauthClientId: OAUTH_CLIENT_ID,
      })
      expect("tenantCredential" in payloadOf(result)).toBe(false)
    }
  })
})

describe("mcp server form payload: per-user OAuth registers its own client", () => {
  it("lets per_user_oauth be saved with no OAuth client, so the server can register one", () => {
    const result = build({ mode: "per_user_oauth", oauthClientId: null })
    expect(result.ok).toBe(true)
    const payload = payloadOf(result)
    expect(payload.credentialMode).toBe("per_user_oauth")
    expect("oauthClientId" in payload).toBe(false)
  })

  it("sends no blank oauthClientId, which the API contract would reject as a non-uuid", () => {
    const payload = payloadOf(build({ mode: "per_user_oauth", oauthClientId: "   " }))
    expect("oauthClientId" in payload).toBe(false)
  })

  it("still sends a chosen OAuth client so an admin can pin a named application", () => {
    const payload = payloadOf(build({ mode: "per_user_oauth", oauthClientId: OAUTH_CLIENT_ID }))
    expect(payload.oauthClientId).toBe(OAUTH_CLIENT_ID)
  })

  it("no longer blocks per_user_oauth in the form at all", () => {
    expect(describeMcpCredentialBlocker(credential({ mode: "per_user_oauth", oauthClientId: null }))).toBeNull()
    expect(describeMcpCredentialBlocker(credential({ mode: "per_user_oauth", oauthClientId: "   " }))).toBeNull()
  })

  it("blocks tenant_shared with no key at all", () => {
    const result = build({ mode: "tenant_shared", value: "   " })
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error("expected the save to be blocked")
    expect(result.reason).toBe("shared_key_required")
  })

  it("allows tenant_shared to keep an already-stored key without retyping it", () => {
    const payload = payloadOf(build({ mode: "tenant_shared", intent: "keep", storedCredentialPresent: true }, "srv-1"))
    expect(payload.credentialMode).toBe("tenant_shared")
    expect("tenantCredential" in payload).toBe(false)
  })

  it("blocks nothing when no authentication is selected", () => {
    expect(describeMcpCredentialBlocker(credential({ mode: "none" }))).toBeNull()
  })
})

describe("mcp server form payload: leaving tenant_shared", () => {
  it("switches to per_user_oauth without sending a credential, so the server clears the stored key", () => {
    const payload = payloadOf(
      build({ mode: "per_user_oauth", oauthClientId: OAUTH_CLIENT_ID, storedCredentialPresent: true }, "srv-1"),
    )
    expect(payload.credentialMode).toBe("per_user_oauth")
    expect("tenantCredential" in payload).toBe(false)
  })

  it("switches to none without sending a credential, so the server clears the stored key", () => {
    const payload = payloadOf(build({ mode: "none", storedCredentialPresent: true }, "srv-1"))
    expect(payload.credentialMode).toBe("none")
    expect("tenantCredential" in payload).toBe(false)
  })

  it("returns a cleared shared key to credentialMode none", () => {
    const payload = payloadOf(build({ mode: "tenant_shared", intent: "clear", storedCredentialPresent: true }, "srv-1"))
    expect(payload.credentialMode).toBe("none")
    expect("tenantCredential" in payload).toBe(false)
  })
})

describe("mcp server form payload: non-credential fields", () => {
  it("omits secrets and headers on an unchanged edit, and sends them on create", () => {
    const created = payloadOf(build({ mode: "none" }))
    expect("secrets" in created).toBe(true)
    expect("headers" in created).toBe(true)

    const edited = payloadOf(build({ mode: "none" }, "srv-1"))
    expect("secrets" in edited).toBe(false)
    expect("headers" in edited).toBe(false)
  })

  it("sends headers on an edit once the header text is dirty", () => {
    const result = buildMcpServerPayload({
      form: form({ headersText: "X-Workspace-Id: acme" }),
      credential: credential({ mode: "none" }),
      editingId: "srv-1",
      secretsDirty: false,
      headersDirty: true,
      callSettings: defaultMcpCallSettingsForm(),
    })
    expect(payloadOf(result).headers).toEqual({ "X-Workspace-Id": "acme" })
  })

  it("trims the URL and drops an empty description", () => {
    const result = buildMcpServerPayload({
      form: form({ url: "  https://mcp.example.com/mcp  ", description: "" }),
      credential: credential({ mode: "none" }),
      editingId: null,
      secretsDirty: false,
      headersDirty: false,
      callSettings: defaultMcpCallSettingsForm(),
    })
    const payload = payloadOf(result)
    expect(payload.url).toBe("https://mcp.example.com/mcp")
    expect(payload.description).toBeUndefined()
  })
})

describe("mcp server form payload: call settings", () => {
  function withSettings(overrides: Partial<ReturnType<typeof defaultMcpCallSettingsForm>>, editingId: string | null) {
    return buildMcpServerPayload({
      form: form(),
      credential: credential({ mode: "none" }),
      editingId,
      secretsDirty: false,
      headersDirty: false,
      callSettings: { ...defaultMcpCallSettingsForm(), ...overrides },
    })
  }

  it("sends the timeouts in milliseconds with the annotation trust and payload capture, on create and on edit", () => {
    for (const editingId of [null, "srv-1"]) {
      const payload = payloadOf(
        withSettings(
          { connectTimeoutSeconds: "10", toolCallTimeoutSeconds: "90", annotationTrust: "trusted", capturePayloads: true },
          editingId,
        ),
      )
      expect(payload).toMatchObject({
        connectTimeoutMs: 10_000,
        toolCallTimeoutMs: 90_000,
        annotationTrust: "trusted",
        capturePayloads: true,
      })
    }
  })

  it("blocks the save with a clear message for a timeout outside 1 to 300 seconds", () => {
    const result = withSettings({ connectTimeoutSeconds: "600" }, null)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toBe("invalid_call_settings")
      expect(result.message).toBe(MCP_SERVER_FORM_BLOCKER_MESSAGES.invalid_call_settings)
    }
  })
})

