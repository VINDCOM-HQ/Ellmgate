import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import type { SignInSettings } from "@vindcom/platform-core/auth/sign-in-settings"
import { SignInConfig } from "./sign-in-config"

const local: SignInSettings.Document = {
  consoleUrl: "https://console.example.com/",
  edition: "community",
  provider: "local",
  issuer: "https://console.example.com",
  clientIds: { desktop: "ellmgate-desktop", tui: "ellmgate-tui", vscode: "ellmgate-vscode" },
  scopes: ["openid", "profile", "email", "groups", "offline_access"],
  apiAudience: "ellmgate-gateway",
  tokenExchange: null,
}

const google: SignInSettings.Document = {
  consoleUrl: "https://console.example.com",
  edition: "enterprise",
  provider: "google",
  issuer: "https://accounts.google.com",
  clientIds: { desktop: "agent-app", tui: "agent-app", vscode: "agent-app" },
  scopes: ["openid", "profile", "email"],
  apiAudience: "ellmgate-gateway",
  tokenExchange: {
    tokenEndpoint: "https://console.example.com/api/oidc/token",
    subjectTokenType: "urn:ietf:params:oauth:token-type:id_token",
  },
}

describe("SignInConfig.fromSettings", () => {
  const originalMode = process.env.ELLMGATE_ENV
  const originalNodeMode = process.env.NODE_ENV

  beforeEach(() => {
    process.env.ELLMGATE_ENV = "development"
    process.env.NODE_ENV = "test"
  })

  afterEach(() => {
    if (originalMode === undefined) delete process.env.ELLMGATE_ENV
    else process.env.ELLMGATE_ENV = originalMode
    if (originalNodeMode === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = originalNodeMode
  })

  it("keeps a Community console on localhost as a local password sign-in in a development build", () => {
    const loopback: SignInSettings.Document = {
      consoleUrl: "http://localhost:5000",
      edition: "community",
      provider: "local",
      issuer: "http://localhost:5000",
      clientIds: { desktop: "ellmgate-desktop", tui: "ellmgate-tui", vscode: "ellmgate-vscode" },
      scopes: ["openid", "profile", "email", "groups", "offline_access"],
      apiAudience: "ellmgate-gateway",
      tokenExchange: null,
    }
    expect(SignInConfig.fromSettings(loopback, "development")?.idpType).toBe("local")
    delete process.env.ELLMGATE_ENV
    expect(SignInConfig.fromSettings(loopback, "development")).toBeNull()
  })

  it("signs in to the console local issuer with the VS Code client", () => {
    expect(SignInConfig.fromSettings(local, "release")).toEqual({
      tenantId: "",
      clientId: "ellmgate-vscode",
      adminConsoleUrl: "https://console.example.com",
      scopes: ["openid", "profile", "email", "groups", "offline_access"],
      discoveryUrl: "https://console.example.com/.well-known/openid-configuration",
      issuer: "https://console.example.com",
      idpType: "local",
    })
  })

  it("discovers an identity provider from its issuer and carries the console token exchange", () => {
    expect(SignInConfig.fromSettings(google, "release")).toEqual({
      tenantId: "",
      clientId: "agent-app",
      adminConsoleUrl: "https://console.example.com",
      scopes: ["openid", "profile", "email"],
      discoveryUrl: "https://accounts.google.com/.well-known/openid-configuration",
      issuer: "https://accounts.google.com",
      idpType: "google",
      tokenExchangeEndpoint: "https://console.example.com/api/oidc/token",
    })
  })

  it("refuses a loopback console over plain HTTP in a release build", () => {
    const loopback = { ...local, consoleUrl: "http://127.0.0.1:5173", issuer: "http://127.0.0.1:5173" }
    expect(SignInConfig.fromSettings(loopback, "release")).toBeNull()
    expect(SignInConfig.fromSettings(loopback, "development")?.discoveryUrl).toBe(
      "http://127.0.0.1:5173/.well-known/openid-configuration",
    )
  })
})
