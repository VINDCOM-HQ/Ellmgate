import { describe, expect, it, mock } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { SessionData } from "#lib/server/session-store.ts"

const routeDir = (import.meta as ImportMeta & { dir: string }).dir
const layoutServerSrc = readFileSync(join(routeDir, "+layout.server.ts"), "utf8")
const layoutSvelteSrc = readFileSync(join(routeDir, "+layout.svelte"), "utf8")
const sidebarSrc = readFileSync(join(routeDir, "../lib/components/AppSidebar.svelte"), "utf8")

const SYNTHETIC_DIRECTORY_ID = "11111111-2222-4333-8444-555555555555"
const TENANT_ID = "66666666-7777-4888-8999-aaaaaaaaaaaa"

function sessionFor(directoryId: string): SessionData {
  return {
    id: "session-1",
    csrfToken: "csrf-token",
    tenantId: TENANT_ID,
    userId: "user-1",
    email: "member@corp.example",
    displayName: "member",
    groups: [],
    directoryId,
    idpType: "entra",
    idpToken: "idp-token",
    idpTokenExp: Date.now() + 60_000,
    refreshToken: null,
    createdAt: Date.now(),
    lastActivityAt: Date.now(),
    idleTimeoutMs: 1_800_000,
    absoluteTimeoutMs: 28_800_000,
    createdFromIp: "127.0.0.1",
  }
}

let presentedSession: SessionData | null = null

mock.module("#lib/server/session-store.ts", () => ({
  SessionStore: { get: async () => presentedSession },
}))
mock.module("#lib/server/session-auth-mode.ts", () => ({
  sessionForAuthMode: async (session: SessionData | null) => session,
}))
mock.module("#lib/server/csrf-cookie-sync.ts", () => ({ ensureCsrfCookie: () => {} }))
mock.module("#lib/server/first-run-setup.ts", () => ({ setupCompletedFor: async () => true }))
mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => {
    throw new Error("licence context unavailable in this test")
  },
  hasLicenseFeature: () => false,
}))
mock.module("#db", () => ({
  db: () => {
    throw new Error("database unavailable in this test")
  },
  withTenantDbTransaction: async () => {
    throw new Error("database unavailable in this test")
  },
}))
const realRuntimeEnv = await import("#runtime-env")
mock.module("#runtime-env", () => ({
  ...realRuntimeEnv,
  isSecureCookies: () => true,
  cookieSameSite: () => "lax" as const,
}))

const { load } = await import("./+layout.server")

function cookieJar(values: Record<string, string>) {
  return {
    get: (name: string) => values[name],
    set: () => {},
    delete: () => {},
    getAll: () => [],
    serialize: () => "",
  }
}

async function loadForDirectory(directoryId: string) {
  presentedSession = sessionFor(directoryId)
  const result = await load({
    cookies: cookieJar({ "__Host-session": "session-1" }),
    url: new URL("http://localhost/"),
  } as never)
  if (!result) throw new Error("layout load returned nothing")
  return result
}

describe("root layout directory handling", () => {
  it("treats a signed-in deployment the same whatever directory it presents", async () => {
    const result = await loadForDirectory(SYNTHETIC_DIRECTORY_ID)

    expect(result.authenticated).toBe(true)
    expect(result.tenantId).toBe(TENANT_ID)
    expect(Object.keys(result)).not.toContain("isUnlimitedTenant")
  })

  it("exposes no directory-specific layout state", () => {
    expect(layoutServerSrc.includes("UNLIMITED_TENANT_ID")).toBe(false)
    expect(layoutServerSrc.includes("isUnlimitedTenant")).toBe(false)
    expect(layoutSvelteSrc.includes("isUnlimitedTenant")).toBe(false)
  })

  it("keeps the licence page in the sidebar for every deployment", () => {
    expect(sidebarSrc.includes("isUnlimitedTenant")).toBe(false)
    expect(sidebarSrc.includes("hideLicenseForUnlimited")).toBe(false)
  })
})
