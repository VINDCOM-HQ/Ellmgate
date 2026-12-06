import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { License } from "@vindcom/platform-core/schemas/license"
import {
  E2E_WIKI_COMMUNITY_TENANT_ID,
  E2E_WIKI_ENTERPRISE_TENANT_ID,
  E2E_WIKI_FIXTURE_ENV,
  assertE2eWikiFixtureBootSafe,
  isE2eWikiFixtureEnabled,
  mintE2eWikiFixtureSession,
  resolveE2eWikiFixtureLicense,
} from "./e2e-wiki-fixture"
import { wikiLayoutDenyReason, WIKI_ENTITLEMENT_DENY_MESSAGE } from "./wiki-entitlement"

describe("e2e wiki fixture license bridge", () => {
  it("is disabled unless E2E_WIKI_FIXTURE=1", () => {
    const previous = process.env[E2E_WIKI_FIXTURE_ENV]
    delete process.env[E2E_WIKI_FIXTURE_ENV]
    expect(isE2eWikiFixtureEnabled()).toBe(false)
    expect(resolveE2eWikiFixtureLicense(E2E_WIKI_COMMUNITY_TENANT_ID)).toBeNull()
    expect(resolveE2eWikiFixtureLicense(E2E_WIKI_ENTERPRISE_TENANT_ID)).toBeNull()
    if (previous === undefined) delete process.env[E2E_WIKI_FIXTURE_ENV]
    else process.env[E2E_WIKI_FIXTURE_ENV] = previous
  })

  it("maps fixture tenants to Community deny and Enterprise allow when enabled", () => {
    const previous = process.env[E2E_WIKI_FIXTURE_ENV]
    process.env[E2E_WIKI_FIXTURE_ENV] = "1"
    try {
      expect(isE2eWikiFixtureEnabled()).toBe(true)
      const community = resolveE2eWikiFixtureLicense(E2E_WIKI_COMMUNITY_TENANT_ID)
      expect(community).not.toBeNull()
      expect(community!.tier).toBe("community")
      expect(community!.features.hiveMind).toBe(false)
      expect(community!.featureAccess.hiveMind).toBe("needs_enterprise")
      expect(
        wikiLayoutDenyReason({
          hasTenantSession: true,
          features: community!.features,
        }),
      ).toBe(WIKI_ENTITLEMENT_DENY_MESSAGE)

      const enterprise = resolveE2eWikiFixtureLicense(E2E_WIKI_ENTERPRISE_TENANT_ID)
      expect(enterprise).not.toBeNull()
      expect(enterprise!.tier).toBe("enterprise")
      expect(enterprise!.features.hiveMind).toBe(true)
      expect(License.hasFeature(enterprise!.features, "hiveMind")).toBe(true)
      expect(
        wikiLayoutDenyReason({
          hasTenantSession: true,
          features: enterprise!.features,
        }),
      ).toBeNull()

      expect(resolveE2eWikiFixtureLicense("11111111-1111-4111-8111-111111111111")).toBeNull()
    } finally {
      if (previous === undefined) delete process.env[E2E_WIKI_FIXTURE_ENV]
      else process.env[E2E_WIKI_FIXTURE_ENV] = previous
    }
  })
})

describe("e2e wiki fixture environment guard", () => {
  it("is enabled only with the flag in a development or test runtime", () => {
    expect(isE2eWikiFixtureEnabled({ E2E_WIKI_FIXTURE: "1", NODE_ENV: "development" })).toBe(true)
    expect(isE2eWikiFixtureEnabled({ E2E_WIKI_FIXTURE: "1", NODE_ENV: "test" })).toBe(true)
  })

  it("stays disabled in production even when the flag is set", () => {
    expect(isE2eWikiFixtureEnabled({ E2E_WIKI_FIXTURE: "1", NODE_ENV: "production" })).toBe(false)
  })

  it("fails closed when NODE_ENV is unset or unrecognised", () => {
    expect(isE2eWikiFixtureEnabled({ E2E_WIKI_FIXTURE: "1" })).toBe(false)
    expect(isE2eWikiFixtureEnabled({ E2E_WIKI_FIXTURE: "1", NODE_ENV: "" })).toBe(false)
    expect(isE2eWikiFixtureEnabled({ E2E_WIKI_FIXTURE: "1", NODE_ENV: "staging" })).toBe(false)
    expect(isE2eWikiFixtureEnabled({ E2E_WIKI_FIXTURE: "1", NODE_ENV: "Production" })).toBe(false)
  })

  it("needs the flag to be exactly 1", () => {
    for (const flag of [undefined, "", "0", "true", "yes", " 1"]) {
      expect(isE2eWikiFixtureEnabled({ E2E_WIKI_FIXTURE: flag, NODE_ENV: "test" })).toBe(false)
    }
  })

  it("grants no fixture licence and mints no session when NODE_ENV=production", async () => {
    const previous = { flag: process.env[E2E_WIKI_FIXTURE_ENV], nodeEnv: process.env.NODE_ENV }
    process.env[E2E_WIKI_FIXTURE_ENV] = "1"
    process.env.NODE_ENV = "production"
    try {
      expect(isE2eWikiFixtureEnabled()).toBe(false)
      expect(resolveE2eWikiFixtureLicense(E2E_WIKI_ENTERPRISE_TENANT_ID)).toBeNull()
      await expect(mintE2eWikiFixtureSession("enterprise")).rejects.toThrow()
    } finally {
      if (previous.flag === undefined) delete process.env[E2E_WIKI_FIXTURE_ENV]
      else process.env[E2E_WIKI_FIXTURE_ENV] = previous.flag
      if (previous.nodeEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = previous.nodeEnv
    }
  })
})

describe("e2e wiki fixture boot guard", () => {
  it("refuses to boot with the flag set under NODE_ENV=production", () => {
    expect(() => assertE2eWikiFixtureBootSafe({ E2E_WIKI_FIXTURE: "1", NODE_ENV: "production" })).toThrow(
      "E2E_WIKI_FIXTURE=1 must not be set when NODE_ENV=production",
    )
  })

  it("boots normally in production without the flag", () => {
    expect(() => assertE2eWikiFixtureBootSafe({ NODE_ENV: "production" })).not.toThrow()
    expect(() => assertE2eWikiFixtureBootSafe({ E2E_WIKI_FIXTURE: "0", NODE_ENV: "production" })).not.toThrow()
  })

  it("boots normally for the Playwright harness (vite dev and bun test)", () => {
    expect(() => assertE2eWikiFixtureBootSafe({ E2E_WIKI_FIXTURE: "1", NODE_ENV: "development" })).not.toThrow()
    expect(() => assertE2eWikiFixtureBootSafe({ E2E_WIKI_FIXTURE: "1", NODE_ENV: "test" })).not.toThrow()
  })

  it("runs in hooks.server.ts before boot migrations, outside the build step", () => {
    const hooks = readFileSync(join(import.meta.dir, "..", "..", "hooks.server.ts"), "utf8")
    const guard = hooks.indexOf("assertE2eWikiFixtureBootSafe()")
    expect(guard).toBeGreaterThan(-1)
    expect(guard).toBeLessThan(hooks.indexOf("await runBootMigrations()"))
    expect(hooks).toContain("if (!building) {\n  assertE2eWikiFixtureBootSafe()")
  })
})
