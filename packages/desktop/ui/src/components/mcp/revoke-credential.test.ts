import { describe, expect, test } from "bun:test"
import { revokeMcpCredential } from "./revoke-credential"

const BASE = "http://127.0.0.1:4096"

type Call = { url: string; init?: RequestInit }

function recorder(response: () => Response | Promise<Response>) {
  const calls: Call[] = []
  const fetchImpl = async (url: string, init?: RequestInit) => {
    calls.push({ url, init })
    return await response()
  }
  return { calls, fetchImpl }
}

function noContent() {
  return new Response(null, { status: 204 })
}

function json(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
    ...init,
  })
}

describe("revoking through the engine", () => {
  test("it deletes the credential on the engine's own route and reports it revoked", async () => {
    const { calls, fetchImpl } = recorder(() => noContent())

    const outcome = await revokeMcpCredential({ baseUrl: BASE, fetch: fetchImpl, serverName: "jira" })

    expect(outcome).toEqual({ kind: "revoked", serverName: "jira", nothingStored: false })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe(`${BASE}/api/v1/mcp-servers/jira/credential`)
    expect(calls[0]?.init?.method).toBe("DELETE")
  })

  test("a server with no stored credential is reported as revoking nothing", async () => {
    const { fetchImpl } = recorder(() =>
      json(
        { error: { code: "mcp_credential_not_found", message: "No credential is stored", status: 404 } },
        { status: 404, headers: { "x-ellmgate-error-code": "mcp_credential_not_found" } },
      ),
    )

    const outcome = await revokeMcpCredential({ baseUrl: BASE, fetch: fetchImpl, serverName: "jira" })

    expect(outcome).toEqual({ kind: "revoked", serverName: "jira", nothingStored: true })
  })

  test("the server name is encoded rather than pasted into the path", async () => {
    const { calls, fetchImpl } = recorder(() => noContent())

    await revokeMcpCredential({ baseUrl: BASE, fetch: fetchImpl, serverName: "a/b" })

    expect(calls[0]?.url).toBe(`${BASE}/api/v1/mcp-servers/a%2Fb/credential`)
  })

  test("an empty server name is refused without a call", async () => {
    const { calls, fetchImpl } = recorder(() => noContent())

    const outcome = await revokeMcpCredential({ baseUrl: BASE, fetch: fetchImpl, serverName: "   " })

    expect(outcome).toMatchObject({ kind: "refused", code: "mcp_server_unknown" })
    expect(calls).toHaveLength(0)
  })

  test("no engine means no call and a reachability refusal", async () => {
    const { calls, fetchImpl } = recorder(() => noContent())

    const outcome = await revokeMcpCredential({ baseUrl: "  ", fetch: fetchImpl, serverName: "jira" })

    expect(outcome).toMatchObject({ kind: "refused", code: "mcp_gateway_unreachable" })
    expect(calls).toHaveLength(0)
  })

  test("a transport failure is a refusal, not a thrown error", async () => {
    const fetchImpl = async () => {
      throw new Error("ECONNREFUSED 127.0.0.1:4096")
    }

    const outcome = await revokeMcpCredential({ baseUrl: BASE, fetch: fetchImpl, serverName: "jira" })

    expect(outcome).toMatchObject({ kind: "refused", code: "mcp_gateway_unreachable" })
    expect(JSON.stringify(outcome)).not.toContain("ECONNREFUSED")
  })
})

describe("a refusal renders this surface's own words", () => {
  test("the engine's code is read from the header first, then the body", async () => {
    const fromHeader = await revokeMcpCredential({
      baseUrl: BASE,
      fetch: async () =>
        new Response(
          JSON.stringify({ error: { code: "mcp_revocation_rejected", message: "engine prose", status: 400 } }),
          {
            status: 403,
            headers: { "Content-Type": "application/json", "x-ellmgate-error-code": "mcp_revocation_denied" },
          },
        ),
      serverName: "jira",
    })
    expect(fromHeader).toMatchObject({ kind: "refused", code: "mcp_revocation_denied" })

    const fromBody = await revokeMcpCredential({
      baseUrl: BASE,
      fetch: async () =>
        json({ error: { code: "mcp_revocation_denied", message: "engine prose", status: 400 } }, { status: 403 }),
      serverName: "jira",
    })
    expect(fromBody).toMatchObject({ kind: "refused", code: "mcp_revocation_denied" })
  })

  test("nothing the engine or the gateway wrote reaches the outcome", async () => {
    const PROSE = "vault statement failed at mcp_user_credentials.sql:214"
    const outcome = await revokeMcpCredential({
      baseUrl: BASE,
      fetch: async () =>
        json({ error: { code: "mcp_revocation_denied", message: PROSE, status: 400 } }, { status: 403 }),
      serverName: "jira",
    })

    expect(JSON.stringify(outcome)).not.toContain(PROSE)
    expect(outcome).toMatchObject({
      kind: "refused",
      serverName: "jira",
      code: "mcp_revocation_denied",
      messageKey: "mcpPanel.revoke.refusal.denied",
    })
  })

  test("an unrecognised refusal falls back to this surface's generic sentence", async () => {
    const outcome = await revokeMcpCredential({
      baseUrl: BASE,
      fetch: async () =>
        json({ error: { code: "mcp_revocation_teapot", message: "who knows", status: 400 } }, { status: 418 }),
      serverName: "jira",
    })

    expect(outcome).toMatchObject({
      kind: "refused",
      code: undefined,
      messageKey: "mcpPanel.revoke.refusal.unknown",
    })
  })

  test("a success other than 204 is refused rather than read as a revocation", async () => {
    const outcome = await revokeMcpCredential({
      baseUrl: BASE,
      fetch: async () => json({ data: { serverName: "jira" } }),
      serverName: "jira",
    })

    expect(outcome).toMatchObject({ kind: "refused", code: "mcp_revocation_unusable" })
  })
})

describe("revoking is not the withhold toggle", () => {
  test("it sends one DELETE to the credential sub-resource and nothing else", async () => {
    const calls: Array<{ url: string; method: string | undefined }> = []
    await revokeMcpCredential({
      baseUrl: BASE,
      serverName: "jira",
      fetch: async (url: string, init?: RequestInit) => {
        calls.push({ url, method: init?.method })
        return new Response(null, { status: 204 })
      },
    })
    expect(calls).toEqual([{ url: `${BASE}/api/v1/mcp-servers/jira/credential`, method: "DELETE" }])
  })
})
