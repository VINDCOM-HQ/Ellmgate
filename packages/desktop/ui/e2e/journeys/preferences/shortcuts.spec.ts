import type { Locator, Page } from "@playwright/test"
import { test, expect } from "../../support/harness"
import { dialogs, dismissDialog, escapeAndExpectClosed } from "../../pages/dialogs"
import {
  expectStoredSetting,
  openShortcuts,
  rebindShortcut,
  recordShortcut,
  shortcutButton,
} from "../../pages/settings"
import { isSidebarCollapsed } from "../../pages/sidebar"
import { seedBeforeLoad, STORAGE_KEYS } from "../../support/browser-storage"
import { uniqueLabel, withSession } from "../../support/sessions"
import { shortcutModifier } from "../../support/engine"
import { en } from "../../support/ui-strings"

type DialogShortcutCase = {
  readonly title: string
  readonly id: string
  readonly initially: string
  readonly record: string
  readonly shows: string
  readonly stored: string
  readonly trigger: string
  readonly target: (page: Page) => Locator
  readonly close: (page: Page, dialog: Locator) => Promise<void>
}

const DIALOG_SHORTCUTS: readonly DialogShortcutCase[] = [
  {
    title: "a rebound settings shortcut opens settings",
    id: "prefs:show",
    initially: ",",
    record: `${shortcutModifier}+Slash`,
    shows: "/",
    stored: "mod+/",
    trigger: `${shortcutModifier}+Slash`,
    target: (page) => dialogs(page),
    close: dismissDialog,
  },
  {
    title: "a rebound file shortcut opens the file picker",
    id: "files:find",
    initially: "P",
    record: `${shortcutModifier}+Shift+KeyF`,
    shows: "F",
    stored: "mod+shift+f",
    trigger: `${shortcutModifier}+Shift+F`,
    target: (page) => dialogs(page).filter({ has: page.getByPlaceholder(en["finder.input"]) }),
    close: escapeAndExpectClosed,
  },
  {
    title: "a rebound palette shortcut opens the command palette",
    id: "palette:show",
    initially: "P",
    record: `${shortcutModifier}+Shift+KeyK`,
    shows: "K",
    stored: "mod+shift+k",
    trigger: `${shortcutModifier}+Shift+K`,
    target: (page) => dialogs(page).filter({ has: page.getByRole("textbox").first() }),
    close: escapeAndExpectClosed,
  },
]

test.describe("keyboard shortcut settings", () => {
  test("a rebound sidebar shortcut toggles the sidebar", async ({ page, openSession }) => {
    await openSession()
    const dialog = await rebindShortcut(page, {
      id: "layout:sidebar",
      initially: "B",
      keys: `${shortcutModifier}+Shift+KeyY`,
      shows: "Y",
      stored: "mod+shift+y",
    })
    await dismissDialog(page, dialog)

    const startedCollapsed = await isSidebarCollapsed(page)
    await page.keyboard.press(`${shortcutModifier}+Shift+Y`)
    await expect.poll(() => isSidebarCollapsed(page)).toBe(!startedCollapsed)
    await page.keyboard.press(`${shortcutModifier}+Shift+Y`)
    await expect.poll(() => isSidebarCollapsed(page)).toBe(startedCollapsed)
  })

  test("Restore defaults brings back the built-in shortcuts", async ({ page, openSession }) => {
    await seedBeforeLoad(page, STORAGE_KEYS.settings, { keybinds: { "layout:sidebar": "mod+shift+x" } })
    await openSession()

    const dialog = await openShortcuts(page)
    const sidebarShortcut = shortcutButton(dialog, "layout:sidebar")
    await expect(sidebarShortcut).toContainText("X")

    const reset = dialog.getByRole("button", { name: en["preferences.keys.reset"] })
    await expect(reset).toBeEnabled()
    await reset.click()

    await expect(sidebarShortcut).toContainText("B")
    await expectStoredSetting(page, ["keybinds", "layout:sidebar"], undefined)
    await dismissDialog(page, dialog)
  })

  test("a shortcut saved under an unknown command id is kept as its own row", async ({ page, openSession }) => {
    const unknownId = "sidebar.toggle"
    await seedBeforeLoad(page, STORAGE_KEYS.settings, { keybinds: { [unknownId]: "mod+shift+j" } })
    await openSession()

    const dialog = await openShortcuts(page)
    await expect(dialog.getByText(unknownId, { exact: true })).toBeVisible()
    await expect(shortcutButton(dialog, unknownId)).toContainText("J")
    await expect(shortcutButton(dialog, "layout:sidebar")).toContainText("B")
    await expectStoredSetting(page, ["keybinds", unknownId], "mod+shift+j")
    await dismissDialog(page, dialog)

    const startedCollapsed = await isSidebarCollapsed(page)
    await page.keyboard.press(`${shortcutModifier}+Shift+J`)
    await page.keyboard.press(`${shortcutModifier}+B`)
    await expect.poll(() => isSidebarCollapsed(page)).toBe(!startedCollapsed)
    await expectStoredSetting(page, ["keybinds", unknownId], "mod+shift+j")
  })

  test("Delete clears the sidebar shortcut", async ({ page, openSession }) => {
    await openSession()
    const dialog = await openShortcuts(page)
    const sidebarShortcut = shortcutButton(dialog, "layout:sidebar")
    await expect(sidebarShortcut).toContainText("B")

    await recordShortcut(page, sidebarShortcut, "Delete")
    await expect(sidebarShortcut).toHaveText(en["preferences.keys.none"])
    await expectStoredSetting(page, ["keybinds", "layout:sidebar"], "none")
    await dismissDialog(page, dialog)

    await page.keyboard.press(`${shortcutModifier}+B`)
    await expect(page).toHaveURL(/\/session/)
  })

  for (const shortcut of DIALOG_SHORTCUTS) {
    test(shortcut.title, async ({ page, openSession }) => {
      await openSession()
      const settings = await rebindShortcut(page, {
        id: shortcut.id,
        initially: shortcut.initially,
        keys: shortcut.record,
        shows: shortcut.shows,
        stored: shortcut.stored,
      })
      await dismissDialog(page, settings)

      const opened = shortcut.target(page)
      await expect(opened).toHaveCount(0)
      await page.keyboard.press(shortcut.trigger)
      await expect(opened).toBeVisible()
      await shortcut.close(page, opened)
    })
  }

  test("a rebound new-session shortcut starts a fresh session", async ({ page, engine, openSession }) => {
    await withSession(engine, uniqueLabel("e2e keybind session"), async ({ id }) => {
      await openSession(id)
      expect(page.url()).toContain(`/session/${id}`)

      const dialog = await rebindShortcut(page, {
        id: "chat:start",
        keys: `${shortcutModifier}+Shift+KeyN`,
        shows: "N",
        stored: "mod+shift+n",
      })
      await dismissDialog(page, dialog)

      await page.keyboard.press(`${shortcutModifier}+Shift+N`)
      await expect(page).toHaveURL(/\/session\/?$/)
      expect(page.url()).not.toContain(id)
    })
  })
})
