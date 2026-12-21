import { describe, expect, it, mock } from "bun:test"
import { render } from "svelte/server"
import { registerSvelteSsr } from "../../../test-support/svelte-ssr.ts"

registerSvelteSsr()

const appPage: { data: Record<string, unknown>; url: URL } = {
  data: {},
  url: new URL("http://localhost/usage"),
}

mock.module("$app/state", () => ({ page: appPage }))
mock.module("$app/navigation", () => ({ refreshAll: async () => {}, goto: async () => {}, replaceState: () => {}, beforeNavigate: () => {} }))
mock.module("#lib/stores/toast.svelte.ts", () => ({ addToast: () => {} }))
mock.module("#lib/dialogs.svelte.ts", () => ({ confirmDialog: async () => false }))

const { default: UsagePage } = await import("./+page.svelte")

const EXPORT_BUTTON = "Export chargeback CSV"
const CHARGEBACK_ONLY = 'data-testid="usage-chargeback-only"'

function renderFor(permissionFlags: Readonly<Record<string, boolean>>): string {
  appPage.data = { permissionFlags }
  return render(UsagePage).body
}

describe("usage page chargeback export", () => {
  it("offers the export to export_chargeback alone, without the usage analytics it cannot read", () => {
    const body = renderFor({ export_chargeback: true })
    expect(body).toContain(CHARGEBACK_ONLY)
    expect(body).toContain(EXPORT_BUTTON)
  })

  it("offers the export beside the analytics to export_chargeback or manage_departments", () => {
    for (const flags of [{ view_all_usage: true, export_chargeback: true }, { manage_departments: true }]) {
      const body = renderFor(flags)
      expect(body).not.toContain(CHARGEBACK_ONLY)
      expect(body).toContain(EXPORT_BUTTON)
    }
  })

  it("hides the export from a usage reader without export_chargeback or manage_departments", () => {
    for (const flags of [{ view_all_usage: true }, { view_department_usage: true }]) {
      const body = renderFor(flags)
      expect(body).not.toContain(EXPORT_BUTTON)
      expect(body).not.toContain(CHARGEBACK_ONLY)
    }
  })
})
