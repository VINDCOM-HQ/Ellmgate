import { describe, expect, it, mock } from "bun:test"
import { catalogFor } from "../src/l10n/catalog"
import { SUPPORTED_LOCALES } from "../src/l10n/locales"

type Shown = { readonly body: string; readonly title: string | undefined }

const shown: Shown[] = []

mock.module("@tauri-apps/plugin-dialog", () => ({
  message: async (body: string, options?: { title?: string }) => {
    shown.push({ body, title: options?.title })
  },
}))

mock.module("@tauri-apps/plugin-store", () => ({
  Store: { load: async () => ({ get: async () => ({ locale: "de" }) }) },
}))

describe("managed updates notice", () => {
  it("shows the catalogue title and body in the saved language", async () => {
    const { showManagedUpdatesNotice } = await import("../src/shell/managed-updates")
    await showManagedUpdatesNotice()
    const german = catalogFor("de")
    expect(shown).toEqual([
      { body: german["desktop.notice.updatesManagedDetail"], title: german["desktop.notice.updatesManaged"] },
    ])
  })

  it("has its own wording in every shipped locale", () => {
    const english: Readonly<Record<string, string>> = catalogFor("en")
    for (const locale of SUPPORTED_LOCALES.filter((code) => code !== "en")) {
      const catalog: Readonly<Record<string, string>> = catalogFor(locale)
      expect(catalog["desktop.notice.updatesManagedDetail"]).not.toBe(english["desktop.notice.updatesManagedDetail"])
    }
  })
})
