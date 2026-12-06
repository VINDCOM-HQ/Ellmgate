import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"

registerSvelteSsr()

const appPage: { data: Record<string, unknown>; url: URL } = {
  data: {},
  url: new URL("http://localhost/departments"),
}

mock.module("$app/state", () => ({ page: appPage }))
mock.module("#lib/stores/toast.svelte.ts", () => ({ addToast: () => undefined }))
mock.module("#lib/dialogs.svelte.ts", () => ({ confirmDialog: async () => false }))

const { default: DepartmentsPage } = await import("./+page.svelte")
const { default: DepartmentIdpRulesCard } = await import("#lib/components/departments/DepartmentIdpRulesCard.svelte")
const { IDP_RULES_LOCKED_TEXT: LOCKED_TEXT } = await import("#lib/department-idp-rules.ts")

const DEPARTMENT_READERS: ReadonlyArray<Readonly<Record<string, boolean>>> = [
  { view_all_usage: true },
  { view_department_usage: true },
]

function renderFor(permissionFlags: Readonly<Record<string, boolean>>): string {
  appPage.data = { permissionFlags }
  return render(DepartmentsPage).body
}

describe("departments page access", () => {
  it("offers the CSV import only to manage_departments", () => {
    expect(renderFor({ manage_departments: true })).toContain("Import CSV")
    for (const flags of DEPARTMENT_READERS) {
      expect(renderFor(flags)).not.toContain("Import CSV")
    }
  })

  it("offers Add Department only to manage_departments", () => {
    expect(renderFor({ manage_departments: true })).toContain("Add Department")
    for (const flags of DEPARTMENT_READERS) {
      expect(renderFor(flags)).not.toContain("Add Department")
    }
  })
})

describe("departments page IdP group rules licence", () => {
  function renderCard(canManage: boolean, access: string | undefined): string {
    return render(DepartmentIdpRulesCard, { props: { departments: [], canManage, access } }).body
  }

  it("offers Add rule to manage_departments when the identity provider licence is active", () => {
    const body = renderCard(true, "available")
    expect(body).toContain("Add rule")
    expect(body).not.toContain(LOCKED_TEXT)
  })

  it("shows the locked state and no rule controls under a Community licence", () => {
    for (const access of ["needs_enterprise", "unavailable"]) {
      const body = renderCard(true, access)
      expect(body).toContain(LOCKED_TEXT)
      expect(body).not.toContain("Add rule")
      expect(body).toContain("IdP group rules")
    }
  })

  it("treats a missing or unknown licence entry as locked", () => {
    for (const access of [undefined, "bogus"]) {
      const body = renderCard(true, access)
      expect(body).toContain(LOCKED_TEXT)
      expect(body).not.toContain("Add rule")
    }
  })

  it("never offers Add rule or the licence prompt to a reader", () => {
    for (const access of ["available", "needs_enterprise"]) {
      const body = renderCard(false, access)
      expect(body).not.toContain("Add rule")
      expect(body).not.toContain("Activate Enterprise")
    }
  })

  it("passes the identity provider licence state from the page data to the card", () => {
    const source = readFileSync(join(import.meta.dir, "+page.svelte"), "utf8")
    expect(source).toMatch(/licenseFeatureAccess\?\.oidcSso/)
    expect(source).toMatch(/<DepartmentIdpRulesCard[^>]*access=\{/)
  })
})
