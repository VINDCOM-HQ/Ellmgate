import { describe, expect, it } from "bun:test"
import { CommunityToken } from "@vindcom/platform-core/auth/community-token"
import { RuntimeBearerError, refreshEndReason, signOutRuntime, updateRuntimeBearer } from "./agent-auth-runtime"

const SIGN_IN_STATUS = {
  data: {
    signedIn: true,
    sessionAssurance: "idp_auth_time",
    policyVerified: true,
    idleTimeoutMinutes: 30,
    absoluteTimeoutHours: 12,
    deploymentSessionAssurance: "idp_auth_time",
  },
}

function signedIn() {
  return { ok: true, status: 200, text: async () => JSON.stringify(SIGN_IN_STATUS) }
}

describe("updateRuntimeBearer", () => {
  it("refuses a hand-off reply that does not carry the sign-in status", async () => {
    const refusal = await updateRuntimeBearer(
      { baseUrl: "http://localhost", authHeader: undefined, directory: "/tmp/work" },
      "token",
      async () => ({ ok: true, status: 204 }),
    ).catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(RuntimeBearerError)
  })

  it("sends bearer updates through the authenticated runtime endpoint", async () => {
    const requests: Array<{ url: string; init: { headers: Record<string, string>; body: string } }> = []
    await updateRuntimeBearer(
      { baseUrl: "http://127.0.0.1:4096", authHeader: "Basic abc", directory: "/tmp/work" },
      "gateway-token",
      async (url, init) => {
        requests.push({ url, init })
        return signedIn()
      },
    )

    expect(requests).toHaveLength(1)
    expect(requests[0]?.url).toBe("http://127.0.0.1:4096/api/v1/sign-in")
    expect(requests[0]?.init.headers.Authorization).toBe("Basic abc")
    expect(requests[0]?.init.headers["x-ellmgate-client"]).toMatch(/^vscode\/[A-Za-z0-9.+-]+; api=1; rev=1$/)
    expect(requests[0]?.init.headers["x-ellmgate-workspace"]).toBeUndefined()
    expect(JSON.parse(requests[0]?.init.body ?? "{}")).toEqual({ bearer: "gateway-token" })
  })

  it("reports identity conflicts for a safe process restart", async () => {
    await expect(
      updateRuntimeBearer(
        { baseUrl: "http://localhost", authHeader: undefined, directory: "/tmp/work" },
        "different-user",
        async () => ({ ok: false, status: 409 }),
      ),
    ).rejects.toEqual(new RuntimeBearerError(409))
  })

  it("carries the enrolment refusal of a device enrolled with another deployment, not an identity conflict", async () => {
    const refusal = await updateRuntimeBearer(
      { baseUrl: "http://localhost", authHeader: undefined, directory: "/tmp/work" },
      "token",
      async () => ({
        ok: false,
        status: 409,
        text: async () =>
          JSON.stringify({
            error: {
              code: "device_not_recognised",
              message: "x",
              status: 409,
              details: { consoleHost: "localhost:5000" },
            },
          }),
      }),
    ).catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(RuntimeBearerError)
    expect(refusal instanceof RuntimeBearerError ? refusal.enrolment : null).toEqual({
      reason: "device_not_recognised",
      consoleHost: "localhost:5000",
    })
  })

  it("marks only the hand-off right after an interactive sign-in as interactive", async () => {
    const bodies: string[] = []
    const record = async (_url: string, init: { body: string }) => {
      bodies.push(init.body)
      return signedIn()
    }
    const connection = { baseUrl: "http://localhost", authHeader: undefined, directory: "/tmp/work" }
    const client = { agentType: "vscode" as const, agentVersion: "1.2.3" }
    await updateRuntimeBearer(connection, "id-token", record, client, true, "2026-11-17T01:30:00.000Z")
    await updateRuntimeBearer(connection, "id-token", record, client)
    expect(bodies.map((body) => JSON.parse(body))).toEqual([
      {
        bearer: "id-token",
        agentType: "vscode",
        agentVersion: "1.2.3",
        interactive: true,
        authenticatedAt: "2026-11-17T01:30:00.000Z",
      },
      { bearer: "id-token", agentType: "vscode", agentVersion: "1.2.3" },
    ])
  })

  it("carries the engine's re-authentication code when it refuses the bearer", async () => {
    const refusal = await updateRuntimeBearer(
      { baseUrl: "http://localhost", authHeader: undefined, directory: "/tmp/work" },
      "id-token-without-auth-time",
      async () => ({
        ok: false,
        status: 401,
        text: async () =>
          JSON.stringify({ error: { code: "reauthentication_required", message: "Sign in again.", status: 401 } }),
      }),
    ).catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(RuntimeBearerError)
    expect(refusal instanceof RuntimeBearerError && refusal.code).toBe("reauthentication_required")
    const plain = await updateRuntimeBearer(
      { baseUrl: "http://localhost", authHeader: undefined, directory: "/tmp/work" },
      "token",
      async () => ({ ok: false, status: 401, text: async () => "Unauthorized" }),
    ).catch((error: unknown) => error)
    expect(plain instanceof RuntimeBearerError && plain.code).toBeNull()
  })

  it("identifies the host client alongside a bearer so the engine registers as VS Code", async () => {
    const bodies: string[] = []
    await updateRuntimeBearer(
      { baseUrl: "http://localhost", authHeader: undefined, directory: "/tmp/work" },
      "gateway-token",
      async (_url, init) => {
        bodies.push(init.body)
        return signedIn()
      },
      { agentType: "vscode", agentVersion: "1.2.3" },
    )
    expect(JSON.parse(bodies[0] ?? "{}")).toEqual({
      bearer: "gateway-token",
      agentType: "vscode",
      agentVersion: "1.2.3",
    })
  })
})

describe("signOutRuntime", () => {
  it("asks the engine to sign out, which also tells the admin console", async () => {
    const requests: Array<{ url: string; init: { method: string; headers: Record<string, string>; body?: string } }> =
      []
    await signOutRuntime(
      { baseUrl: "http://127.0.0.1:4096", authHeader: "Basic abc", directory: "/tmp/work" },
      async (url, init) => {
        requests.push({ url, init })
        return { ok: true, status: 204 }
      },
    )
    expect(requests).toHaveLength(1)
    expect(requests[0]?.url).toBe("http://127.0.0.1:4096/api/v1/sign-in")
    expect(requests[0]?.init.method).toBe("DELETE")
    expect(requests[0]?.init.headers.Authorization).toBe("Basic abc")
    expect(requests[0]?.init.body).toBeUndefined()
  })

  it("reports an IdP refusal as the end reason", async () => {
    const urls: string[] = []
    await signOutRuntime(
      { baseUrl: "http://localhost", authHeader: undefined, directory: "/tmp/work" },
      async (url) => {
        urls.push(url)
        return { ok: true, status: 204 }
      },
      "idp_refused",
    )
    expect(urls).toEqual(["http://localhost/api/v1/sign-in?endReason=idp_refused"])
  })

  it("fails when the engine refuses", async () => {
    await expect(
      signOutRuntime({ baseUrl: "http://localhost", authHeader: undefined, directory: "/tmp/work" }, async () => ({
        ok: false,
        status: 403,
      })),
    ).rejects.toEqual(new RuntimeBearerError(403))
  })
})

describe("idp refusal", () => {
  it("treats only definitive refresh refusals from the refresh's own source as an IdP refusal", () => {
    const entra =
      'Token refresh failed: 400 - {"error":"invalid_grant","error_description":"AADSTS50105: not assigned"}'
    const consoleRefusal = JSON.stringify({
      error: "access_denied",
      error_description: "The account is disabled, suspended or deleted.",
      reason: "account_refused",
    })
    expect(refreshEndReason("enterprise", new Error(entra))).toBe("idp_refused")
    expect(refreshEndReason("community", new Error(entra))).toBeNull()
    expect(
      refreshEndReason("community", new CommunityToken.RefreshRejected(400, "access_denied", "account_refused")),
    ).toBe("idp_refused")
    expect(refreshEndReason("enterprise", new Error(`Token refresh failed: 400 - ${consoleRefusal}`))).toBeNull()
    expect(
      refreshEndReason("enterprise", new Error('Token refresh failed: 400 - {"error":"invalid_grant"}')),
    ).toBeNull()
    expect(
      refreshEndReason("enterprise", new Error('Token refresh failed: 400 - {"error":"interaction_required"}')),
    ).toBeNull()
    expect(refreshEndReason("enterprise", new Error("fetch failed"))).toBeNull()
  })
})
