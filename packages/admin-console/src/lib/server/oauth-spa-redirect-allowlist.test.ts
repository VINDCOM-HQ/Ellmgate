import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test"

mock.module("#runtime-env", () => ({
  env: () => ({ ADMIN_CONSOLE_URL: "https://console.corp.example" }),
}))

const { isAllowedSpaOAuthRedirectUri, isAllowedWebuiRedirectUri, spaOAuthAllowedOrigins } = await import(
  "#lib/server/oauth-spa-redirect-allowlist.ts"
)

const ORIGINAL_NODE_ENV = process.env.NODE_ENV
const ORIGINAL_ADDITIONAL = process.env.ADDITIONAL_CORS_ORIGINS

function restore(name: "NODE_ENV" | "ADDITIONAL_CORS_ORIGINS", value: string | undefined): void {
  if (value === undefined) delete process.env[name]
  else process.env[name] = value
}

describe("spa OAuth redirect allowlist", () => {
  beforeEach(() => {
    process.env.NODE_ENV = "production"
    delete process.env.ADDITIONAL_CORS_ORIGINS
  })

  afterEach(() => {
    restore("NODE_ENV", ORIGINAL_NODE_ENV)
    restore("ADDITIONAL_CORS_ORIGINS", ORIGINAL_ADDITIONAL)
  })

  it("allows the console origin and a validated additional https origin", () => {
    process.env.ADDITIONAL_CORS_ORIGINS = "https://webui.corp.example/"
    expect(isAllowedSpaOAuthRedirectUri("https://console.corp.example/auth/callback")).toBe(true)
    expect(isAllowedSpaOAuthRedirectUri("https://webui.corp.example/auth/callback")).toBe(true)
  })

  it("never admits the opaque origin from null or non-http additional entries", () => {
    process.env.ADDITIONAL_CORS_ORIGINS = "null,vscode-webview://abc123,app://bundle"
    expect(spaOAuthAllowedOrigins().has("null")).toBe(false)
    expect(isAllowedSpaOAuthRedirectUri("vscode-webview://abc123/auth/callback")).toBe(false)
    expect(isAllowedSpaOAuthRedirectUri("app://bundle/auth/callback")).toBe(false)
  })

  it("does not admit a plain http additional origin in production", () => {
    process.env.ADDITIONAL_CORS_ORIGINS = "http://webui.corp.example"
    expect(isAllowedSpaOAuthRedirectUri("http://webui.corp.example/auth/callback")).toBe(false)
    expect(isAllowedSpaOAuthRedirectUri("http://localhost:4455/auth/callback")).toBe(false)
  })

  it("refuses the desktop shell scheme as a WebUI callback", () => {
    expect(isAllowedWebuiRedirectUri("tauri://localhost/auth/callback")).toBe(false)
  })
})

it("requires explicit development for a plaintext SPA callback", () => {
  const environment = process.env.ELLMGATE_ENV
  const node = process.env.NODE_ENV
  try {
    delete process.env.ELLMGATE_ENV
    process.env.NODE_ENV = "development"
    expect(isAllowedSpaOAuthRedirectUri("http://localhost:4455/auth/callback")).toBe(false)
    process.env.ELLMGATE_ENV = "development"
    expect(isAllowedSpaOAuthRedirectUri("http://localhost:4455/auth/callback")).toBe(true)
    process.env.NODE_ENV = "production"
    expect(isAllowedSpaOAuthRedirectUri("http://localhost:4455/auth/callback")).toBe(false)
  } finally {
    if (environment === undefined) delete process.env.ELLMGATE_ENV
    else process.env.ELLMGATE_ENV = environment
    restore("NODE_ENV", node)
  }
})
