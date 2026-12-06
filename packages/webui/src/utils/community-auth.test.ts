import { describe, it, expect, mock, afterEach, spyOn } from "bun:test"
import type { AuthMode } from "@vindcom/platform-core/auth/auth-mode"
import { AppSignIn } from "@vindcom/platform-core/auth/app-sign-in"
import { COMMUNITY_CLIENT_ID, communityEndpoints, fetchAuthMode, refreshCommunityTokens } from "./community-auth"

const signal: AuthMode.Signal = {
  mode: "local",
  edition: "community",
  localLoginEnabled: true,
  issuer: "https://console.test",
  oidcProvider: null,
  oidcClientId: null,
  oidcDiscoveryUrl: null,
  oidcScopes: null,
}

const discovered = {
  issuer: "https://console.test",
  token_endpoint: "https://console.test/api/oidc/token",
  authorization_challenge_endpoint: "https://console.test/api/oidc/authorize-challenge",
  jwks_uri: "https://console.test/api/oidc/jwks",
}

afterEach(() => {
  mock.restore()
})

describe("Community sign-in module", () => {
  it("has no browser redirect flow and no password grant", async () => {
    const module = await import("./community-auth")
    expect("buildCommunityAuthUrl" in module).toBe(false)
    expect("exchangeCommunityCode" in module).toBe(false)
    expect("loginWithPassword" in module).toBe(false)
  })
})

describe("fetchAuthMode", () => {
  it("reads the console sign-in settings from the house envelope", async () => {
    const seen: string[] = []
    spyOn(globalThis, "fetch").mockImplementation(async (input: string | URL | Request) => {
      seen.push(String(input))
      return Response.json({ data: signal })
    })
    expect(await fetchAuthMode("https://console.test/")).toEqual(signal)
    expect(seen).toEqual(["https://console.test/api/v1/sign-in-settings"])
  })

  it("refuses a body that is not in the house envelope", async () => {
    spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(signal))
    expect(await fetchAuthMode("https://console.test")).toBeNull()
  })
})

describe("communityEndpoints", () => {
  it("discovers the challenge and token endpoints of the console issuer", async () => {
    spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(discovered))
    expect(await communityEndpoints(signal)).toEqual({
      issuer: "https://console.test",
      tokenEndpoint: discovered.token_endpoint,
      challengeEndpoint: discovered.authorization_challenge_endpoint,
    })
  })

  it("refuses when the deployment is not in Community mode", async () => {
    await expect(communityEndpoints({ ...signal, mode: "oidc" })).rejects.toThrow(AppSignIn.MESSAGES.notAvailable)
    await expect(communityEndpoints({ ...signal, issuer: null })).rejects.toThrow(AppSignIn.MESSAGES.notAvailable)
  })
})

describe("refreshCommunityTokens", () => {
  it("refreshes at the discovered token endpoint as the WebUI client", async () => {
    const bodies: string[] = []
    spyOn(globalThis, "fetch").mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith("/.well-known/openid-configuration")) return Response.json(discovered)
      bodies.push(`${String(input)} ${String(init?.body)}`)
      return Response.json({ access_token: "at", token_type: "Bearer", expires_in: 900 })
    })
    const tokens = await refreshCommunityTokens(signal, "rt")
    expect(tokens.accessToken).toBe("at")
    expect(tokens.refreshToken).toBe("rt")
    expect(bodies[0]).toContain(discovered.token_endpoint)
    expect(bodies[0]).toContain(`client_id=${COMMUNITY_CLIENT_ID}`)
  })
})
