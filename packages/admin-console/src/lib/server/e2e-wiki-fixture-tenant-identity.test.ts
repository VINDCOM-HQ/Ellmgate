import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { E2E_WIKI_COMMUNITY_TENANT_ID, E2E_WIKI_ENTERPRISE_TENANT_ID } from "./e2e-wiki-fixture"

const here = (import.meta as ImportMeta & { dir: string }).dir
const fixtureSource = readFileSync(join(here, "e2e-wiki-fixture.ts"), "utf8")
const authSource = readFileSync(join(here, "auth.ts"), "utf8")

describe("a fixture session keeps the tenant it was minted on", () => {
  it("mints with the fixture tenant as its own directory, so nothing can remap it", () => {
    expect(fixtureSource).toContain("directoryId: tenantId,")
    for (const drifting of ["directoryId: `e2e-wiki-${role}-directory`", 'directoryId: "e2e-wiki']) {
      expect(`${drifting}:${fixtureSource.includes(drifting)}`).toBe(`${drifting}:false`)
    }
  })

  it("uses tenant ids that the tenant self-heal resolves by id rather than by directory lookup", () => {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
    expect(uuid.test(E2E_WIKI_ENTERPRISE_TENANT_ID)).toBe(true)
    expect(uuid.test(E2E_WIKI_COMMUNITY_TENANT_ID)).toBe(true)
    expect(E2E_WIKI_ENTERPRISE_TENANT_ID).not.toBe(E2E_WIKI_COMMUNITY_TENANT_ID)
  })

  it("still reconciles session tenants in the product path, which is what made the drift silent", () => {
    expect(authSource).toContain("SessionStore.updateTenantId")
    expect(authSource).toContain("session tenant remapped")
  })

  it("resolves the fixture licence from the tenant the session actually carries", () => {
    expect(fixtureSource).toContain("resolveE2eWikiFixtureLicense(tenantId)")
  })
})
