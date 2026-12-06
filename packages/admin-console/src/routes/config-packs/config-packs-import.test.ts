import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"
import {
  CONFLICT_STRATEGIES,
  DEFAULT_CONFLICT_STRATEGY,
  SETTINGS_STRATEGY_NOTE,
  settingsSectionBadge,
  canImportConfigPacks,
  importRequestBody,
} from "#lib/config-pack-import.ts"
import { ADVISOR_SECTION_UNLICENSED_NOTE, SECURITY_SECTION_UNLICENSED_NOTE } from "#lib/server/config-pack.ts"

registerSvelteSsr()

const appPage: { data: Record<string, unknown>; url: URL } = {
  data: {},
  url: new URL("http://localhost/config-packs"),
}

mock.module("$app/state", () => ({ page: appPage }))
mock.module("#lib/stores/toast.svelte.ts", () => ({ addToast: () => {} }))

const { default: ConfigPacksPage } = await import("./+page.svelte")
const { default: ConfigPackImportResults } = await import("#lib/components/config-packs/ConfigPackImportResults.svelte")

function pageFor(permissionFlags: Readonly<Record<string, boolean>>): string {
  appPage.data = { permissionFlags }
  return render(ConfigPacksPage).body
}

function tabIds(body: string): string[] {
  return [...body.matchAll(/aria-controls="tabpanel-([a-z-]+)"/g)].map((match) => match[1] ?? "")
}

describe("config pack import permission", () => {
  it("offers the Import tab only to manage_platform, while configuration readers keep Export", () => {
    expect(canImportConfigPacks({ manage_platform: true })).toBe(true)
    expect(canImportConfigPacks({ view_configuration: true })).toBe(false)
    expect(canImportConfigPacks(undefined)).toBe(false)
    const reader = pageFor({ view_configuration: true })
    expect(tabIds(reader)).toEqual(["export"])
    expect(tabIds(pageFor({ manage_platform: true }))).toEqual(["export", "import"])
  })
})

describe("config pack conflict strategy", () => {
  it("sends the chosen conflict strategy with the selected sections, skipping existing items by default", () => {
    expect(DEFAULT_CONFLICT_STRATEGY).toBe("skip")
    const sections = new Set(["personas", "skills"])
    expect(importRequestBody("version: 1", sections, DEFAULT_CONFLICT_STRATEGY)).toEqual({
      yaml: "version: 1",
      sections: ["personas", "skills"],
      strategy: "skip",
    })
    expect(importRequestBody("version: 1", ["personas", "personas"], "overwrite")).toEqual({
      yaml: "version: 1",
      sections: ["personas"],
      strategy: "overwrite",
    })
  })

  it("offers skip, which keeps existing items, and overwrite, which replaces them", () => {
    expect(CONFLICT_STRATEGIES.map((option) => option.value)).toEqual(["skip", "overwrite"])
    expect(CONFLICT_STRATEGIES[0]?.desc).toMatch(/don't already exist/)
    expect(CONFLICT_STRATEGIES[1]?.desc).toMatch(/replace/i)
  })

  it("says that skip keeps existing settings sections and only replace all replaces them", () => {
    expect(CONFLICT_STRATEGIES[0]?.desc).toMatch(/settings/)
    expect(CONFLICT_STRATEGIES[1]?.desc).toMatch(/settings/)
    expect(SETTINGS_STRATEGY_NOTE).toMatch(/Skip existing keeps/)
    expect(SETTINGS_STRATEGY_NOTE).toMatch(/Replace all/)
    expect(SETTINGS_STRATEGY_NOTE).not.toMatch(/always overwritten/)
    expect(settingsSectionBadge("skip")).toBe("kept if set")
    expect(settingsSectionBadge("overwrite")).toBe("replaces")
  })

  it("no longer tells admins that settings sections are always overwritten", () => {
    const body = pageFor({ manage_platform: true })
    expect(body).not.toMatch(/always overwrit/)
  })
})

describe("config pack import results", () => {
  it("shows the licence note for a security or advisor section skipped without its licence", () => {
    const body = render(ConfigPackImportResults, {
      props: {
        results: {
          securityConfig: { created: 0, updated: 0, skipped: 1, errors: [], notes: [SECURITY_SECTION_UNLICENSED_NOTE] },
          advisorConfig: { created: 0, updated: 0, skipped: 1, errors: [], notes: [ADVISOR_SECTION_UNLICENSED_NOTE] },
          personas: { created: 2, updated: 0, skipped: 0, errors: [] },
        },
        labelOf: (key: string) => key,
      },
    }).body.replaceAll("&#39;", "'")
    expect(body).toContain(SECURITY_SECTION_UNLICENSED_NOTE)
    expect(body).toContain(ADVISOR_SECTION_UNLICENSED_NOTE)
    expect(body.match(/1 skipped/g)?.length).toBe(2)
    expect(body).toContain("2 created")
  })
})
