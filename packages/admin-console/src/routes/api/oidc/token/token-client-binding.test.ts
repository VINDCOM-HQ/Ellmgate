import { describe, it, expect, beforeEach, afterAll, mock } from "bun:test"
import {
  authCodeFor,
  codeExchange,
  formRequest,
  harness,
  invoke,
  resetHarness,
  installTokenMocks,
  loadTokenRoute,
} from "./token.test-fixture"

await installTokenMocks(mock)
await loadTokenRoute()

afterAll(() => {
  mock.restore()
})

describe("POST /api/oidc/token, client and grant binding", () => {
  beforeEach(() => {
    resetHarness()
  })

  it("answers 404 when the console uses an external identity provider", async () => {
    harness.authMode = "sso"
    const res = await invoke(codeExchange())
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: "invalid_request" })
  })

  it("no longer offers the resource owner password grant to any client", async () => {
    for (const clientId of ["ellmgate-tui", "ellmgate-desktop", "ellmgate-vscode", "ellmgate-webui"]) {
      const res = await invoke(
        formRequest({ grant_type: "password", client_id: clientId, username: "owner@corp.example", password: "pw" }),
      )
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error: "unsupported_grant_type" })
    }
    expect(harness.accessCalls).toEqual([])
  })

  it("refuses the console's own clients and unknown clients on every grant", async () => {
    for (const clientId of ["ellmgate-console", "ellmgate-console-chat", "other"]) {
      for (const grant of ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:device_code"]) {
        const res = await invoke(formRequest({ grant_type: grant, client_id: clientId }))
        expect(await res.json()).toEqual({ error: "invalid_client" })
      }
    }
  })

  it("refuses a code issued to another app", async () => {
    harness.authCode = authCodeFor({ clientId: "ellmgate-webui" })
    const res = await invoke(codeExchange())
    expect(await res.json()).toEqual({ error: "invalid_grant" })
    expect(harness.accessCalls).toEqual([])
  })

  it("names the retired device grant as unsupported for every app", async () => {
    for (const clientId of ["ellmgate-tui", "ellmgate-desktop", "ellmgate-vscode", "ellmgate-webui"]) {
      const res = await invoke(
        formRequest({
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          client_id: clientId,
          device_code: "x",
        }),
      )
      expect(await res.json()).toEqual({ error: "unsupported_grant_type" })
    }
  })

  it("names an unknown grant type as unsupported", async () => {
    expect(await (await invoke(formRequest({ grant_type: "client_credentials" }))).json()).toEqual({
      error: "unsupported_grant_type",
    })
  })

  it("rejects a body that is not a form", async () => {
    const res = await invoke(
      new Request("https://console.test/api/oidc/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ grant_type: "refresh_token" }),
      }),
    )
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: "invalid_request" })
  })
})
