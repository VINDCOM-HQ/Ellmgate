import type { Page } from "@playwright/test"
import { test, expect } from "../../support/harness"
import {
  dismissDialog,
  openCommandPalette,
  openSettingsDialog,
  openSettingsTab,
  releaseFocus,
  searchBox,
} from "../../pages/dialogs"
import { shortcutModifier } from "../../support/engine"
import { chooseOption, expectStoredSetting, revealSettingsControl, switchParts, themeRadio } from "../../pages/settings"
import { settingsControl } from "../../support/dom-hooks"
import { readStoredJson, seedBeforeLoad, STORAGE_KEYS, storedSetting } from "../../support/browser-storage"
import { de, en } from "../../support/ui-strings"

function rootElement(page: Page) {
  return page.locator("html")
}

async function typography(page: Page) {
  return page.evaluate(() => {
    const style = getComputedStyle(document.documentElement)
    return ["--type-sans", "--type-display", "--type-mono"].map((name) => style.getPropertyValue(name).trim())
  })
}

type SwitchCase = {
  readonly title: string
  readonly control: string
  readonly initially: boolean
  readonly storedAt: readonly string[]
}

const SWITCH_CASES: readonly SwitchCase[] = [
  {
    title: "agent reply notifications can be switched off",
    control: settingsControl.notifyAgent,
    initially: true,
    storedAt: ["notifications", "agent"],
  },
  {
    title: "permission request notifications can be switched off",
    control: settingsControl.notifyPermissions,
    initially: true,
    storedAt: ["notifications", "permissions"],
  },
  {
    title: "error notifications can be switched on",
    control: settingsControl.notifyErrors,
    initially: false,
    storedAt: ["notifications", "errors"],
  },
]

test.describe("general settings", () => {
  test("settings dialog opens, shows the Shortcuts tab and closes", async ({ page, openSession }) => {
    await openSession()
    const dialog = await openSettingsTab(page, "Shortcuts")
    await expect(dialog.getByRole("button", { name: en["preferences.keys.reset"] })).toBeVisible()
    await expect(dialog.getByPlaceholder(en["preferences.keys.filter"])).toBeVisible()
    await dismissDialog(page, dialog)
  })

  test("switching language relabels the settings dialog", async ({ page, openSession }) => {
    await seedBeforeLoad(page, STORAGE_KEYS.language, { locale: "en" })
    await openSession()

    const { dialog, control } = await revealSettingsControl(page, settingsControl.language)
    const heading = dialog.getByRole("tabpanel").getByRole("heading", { level: 2 })
    await expect(heading).toHaveText("General")

    await chooseOption(page, control, "Deutsch")
    await expect(heading).toHaveText(de["preferences.page.general"])

    await chooseOption(page, control, "English")
    await expect(heading).toHaveText("General")
  })

  test("the theme picker applies a theme at once and remembers the last light and dark themes for the system", async ({
    page,
    openSession,
  }) => {
    await page.emulateMedia({ colorScheme: "light" })
    await openSession()
    const { dialog, control: picker } = await revealSettingsControl(page, settingsControl.theme, "Appearance")
    await expect(picker).toHaveAccessibleName("Theme")
    await expect(picker).toHaveAccessibleDescription(en["preferences.row.theme.description"])
    const system = themeRadio(picker, "Match my system")
    await expect(system).toHaveAttribute("aria-checked", "true")
    await expect(rootElement(page)).toHaveAttribute("data-color-scheme", "light")
    await expect(rootElement(page)).toHaveAttribute("data-palette", "dusk")
    expect(await readStoredJson(page, STORAGE_KEYS.appearance)).toBeNull()

    const learnMore = dialog.getByRole("button", { name: "Learn more about Theme" })
    await expect(learnMore).toHaveAttribute("aria-expanded", "false")
    await learnMore.click()
    await expect(learnMore).toHaveAttribute("aria-expanded", "true")
    await expect(dialog.getByText(en["preferences.row.theme.details"])).toBeVisible()

    await themeRadio(picker, "Aqua · Dark").click()
    await expect(rootElement(page)).toHaveAttribute("data-color-scheme", "dark")
    await expect(rootElement(page)).toHaveAttribute("data-palette", "aqua")
    await expect(system).toHaveAttribute("aria-checked", "false")
    await expect
      .poll(() => readStoredJson(page, STORAGE_KEYS.appearance))
      .toEqual({ theme: "aqua-dark", light: "dusk-light", dark: "aqua-dark" })

    await page.keyboard.press("ArrowRight")
    await expect(themeRadio(picker, "Amber · Dark")).toBeFocused()
    await expect(themeRadio(picker, "Amber · Dark")).toHaveAttribute("aria-checked", "true")
    await expect(rootElement(page)).toHaveAttribute("data-palette", "amber")

    await themeRadio(picker, "Rose · Light").click()
    await expect(rootElement(page)).toHaveAttribute("data-color-scheme", "light")
    await system.click()
    await expect(system).toContainText("Rose · Light or Amber · Dark")
    await expect(rootElement(page)).toHaveAttribute("data-palette", "rose")
    await page.emulateMedia({ colorScheme: "dark" })
    await expect(rootElement(page)).toHaveAttribute("data-color-scheme", "dark")
    await expect(rootElement(page)).toHaveAttribute("data-palette", "amber")
    await dismissDialog(page, dialog)

    await page.reload()
    await expect(rootElement(page)).toHaveAttribute("data-color-scheme", "dark")
    await expect(rootElement(page)).toHaveAttribute("data-palette", "amber")
    await expect
      .poll(() => readStoredJson(page, STORAGE_KEYS.appearance))
      .toEqual({ theme: "system", light: "rose-light", dark: "amber-dark" })
  })

  test("a theme syncs to another window, styles high contrast and resets", async ({ page, openSession }) => {
    await page.emulateMedia({ colorScheme: "light" })
    await openSession()
    const { dialog, control: picker } = await revealSettingsControl(page, settingsControl.theme, "Appearance")
    const reset = dialog.getByRole("button", { name: "Reset theme", exact: true })
    await expect(reset).toBeDisabled()

    const other = await page.context().newPage()
    try {
      await other.emulateMedia({ colorScheme: "light" })
      await other.goto(page.url())
      await expect(rootElement(other)).toHaveAttribute("data-palette", "dusk")
      await themeRadio(picker, "Indigo · Light").click()
      await expect(rootElement(other)).toHaveAttribute("data-palette", "indigo")
      await expect
        .poll(() => rootElement(page).evaluate((node) => getComputedStyle(node).getPropertyValue("--primary").trim()))
        .toBe("#5149b6")
      await themeRadio(picker, "Rose · Dark").click()
      await expect(rootElement(other)).toHaveAttribute("data-palette", "rose")
      await expect(rootElement(other)).toHaveAttribute("data-color-scheme", "dark")
      await expect
        .poll(() => rootElement(page).evaluate((node) => getComputedStyle(node).getPropertyValue("--primary").trim()))
        .toBe("#f399b5")

      await themeRadio(picker, "High contrast · Dark").click()
      await expect(rootElement(page)).toHaveAttribute("data-palette", "contrast")
      await expect(rootElement(other)).toHaveAttribute("data-palette", "contrast")
      await expect(dialog).toHaveCSS("background-color", "rgb(10, 10, 10)")
      await expect(dialog).toHaveCSS("border-top-style", "solid")
      await expect(dialog).not.toHaveCSS("border-top-color", "rgb(255, 255, 255)")
      await page.emulateMedia({ colorScheme: "light" })
      await expect(rootElement(page)).toHaveAttribute("data-color-scheme", "dark")

      await reset.click()
      await expect(reset).toBeDisabled()
      await expect(rootElement(page)).toHaveAttribute("data-palette", "dusk")
      await expect(rootElement(page)).toHaveAttribute("data-color-scheme", "light")
      await expect(rootElement(other)).toHaveAttribute("data-palette", "dusk")
      await expect(rootElement(other)).toHaveAttribute("data-color-scheme", "light")
      await expect
        .poll(() => readStoredJson(page, STORAGE_KEYS.appearance))
        .toEqual({ theme: "system", light: "dusk-light", dark: "dusk-dark" })
    } finally {
      await other.close()
    }
  })

  test("an upgrade keeps the colour mode and palette chosen before themes were merged", async ({
    page,
    openSession,
  }) => {
    await page.emulateMedia({ colorScheme: "dark" })
    await seedBeforeLoad(page, STORAGE_KEYS.appearance, { scheme: "light", palette: "rose" })
    await openSession()
    await expect(rootElement(page)).toHaveAttribute("data-color-scheme", "light")
    await expect(rootElement(page)).toHaveAttribute("data-palette", "rose")
    await expect
      .poll(() => readStoredJson(page, STORAGE_KEYS.appearance))
      .toEqual({ theme: "rose-light", light: "rose-light", dark: "rose-dark" })
    const { control: picker } = await revealSettingsControl(page, settingsControl.theme, "Appearance")
    await expect(themeRadio(picker, "Rose · Light")).toHaveAttribute("aria-checked", "true")
  })

  test("an upgrade keeps following the system with the palette chosen before", async ({ page, openSession }) => {
    await page.emulateMedia({ colorScheme: "dark" })
    await seedBeforeLoad(page, STORAGE_KEYS.appearance, { scheme: "system", palette: "aqua" })
    await openSession()
    await expect(rootElement(page)).toHaveAttribute("data-color-scheme", "dark")
    await expect(rootElement(page)).toHaveAttribute("data-palette", "aqua")
    const { control: picker } = await revealSettingsControl(page, settingsControl.theme, "Appearance")
    await expect(themeRadio(picker, "Match my system")).toHaveAttribute("aria-checked", "true")
    await expect(themeRadio(picker, "Match my system")).toContainText("Aqua · Light or Aqua · Dark")
    await page.emulateMedia({ colorScheme: "light" })
    await expect(rootElement(page)).toHaveAttribute("data-palette", "aqua")
    await expect(rootElement(page)).toHaveAttribute("data-color-scheme", "light")
  })

  test("theme commands apply the requested theme and switch between light and dark", async ({ page, openSession }) => {
    await page.emulateMedia({ colorScheme: "light" })
    await openSession()
    const dialog = await openCommandPalette(page)
    await searchBox(dialog).fill("Theme: Amber · Dark")
    const command = dialog.getByText("Theme: Amber · Dark", { exact: true })
    await expect(command).toBeVisible()
    await command.dispatchEvent("click")
    await expect(rootElement(page)).toHaveAttribute("data-palette", "amber")
    await expect(rootElement(page)).toHaveAttribute("data-color-scheme", "dark")
    await expect
      .poll(() => readStoredJson(page, STORAGE_KEYS.appearance))
      .toEqual({ theme: "amber-dark", light: "dusk-light", dark: "amber-dark" })

    if (await dialog.isVisible()) await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)
    await releaseFocus(page)
    await page.keyboard.press(`${shortcutModifier}+Shift+H`)
    await expect(page.getByText(en["appearance.toast.accent"], { exact: true }).first()).toBeVisible()
    await expect(rootElement(page)).toHaveAttribute("data-color-scheme", "light")
    await expect(rootElement(page)).toHaveAttribute("data-palette", "amber")
    await expect
      .poll(() => readStoredJson(page, STORAGE_KEYS.appearance))
      .toEqual({ theme: "amber-light", light: "amber-light", dark: "amber-dark" })
  })

  test("compact Settings tabs and theme controls work by keyboard without horizontal panel overflow", async ({
    page,
    openSession,
  }) => {
    await page.setViewportSize({ width: 520, height: 660 })
    await openSession()
    const dialog = await openSettingsDialog(page)
    const tabs = dialog.getByRole("tablist")
    const panel = dialog.getByRole("tabpanel")
    await expect(tabs).toHaveAttribute("aria-orientation", "horizontal")
    await expect(dialog.getByRole("button", { name: /Language/ })).toBeInViewport()
    await expect.poll(() => panel.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
    await tabs.getByRole("tab", { name: "General" }).press("ArrowRight")
    await expect(tabs.getByRole("tab", { name: "Appearance" })).toBeFocused()
    await expect(tabs.getByRole("tab", { name: "Appearance" })).toHaveAttribute("aria-selected", "true")
    await expect(themeRadio(dialog, "Match my system")).toBeInViewport()
    await expect.poll(() => panel.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
    await dismissDialog(page, dialog)
  })

  test("App font applies to settings, body text, display headings and code roles across reloads", async ({
    page,
    openSession,
  }) => {
    await openSession()
    const { dialog, control } = await revealSettingsControl(page, settingsControl.font, "Appearance")
    const defaults = await typography(page)
    expect(defaults[2]).toContain("IBM Plex Mono")
    await expect(dialog.getByRole("button", { name: /App font/ })).toBeVisible()

    await chooseOption(page, control, "JetBrains Mono")
    await expectStoredSetting(page, ["appearance", "appFont"], "jetbrains-mono")
    await expect.poll(async () => new Set(await typography(page)).size).toBe(1)
    await expect(dialog.getByRole("heading", { name: "Appearance", exact: true })).toHaveCSS(
      "font-family",
      /JetBrains Mono/,
    )
    await expect(page.locator("body")).toHaveCSS("font-family", /JetBrains Mono/)
    await page.reload()
    await expect(page.locator("body")).toHaveCSS("font-family", /JetBrains Mono/)

    const reopened = await revealSettingsControl(page, settingsControl.font, "Appearance")
    await chooseOption(page, reopened.control, "Default")
    await expect.poll(() => typography(page)).toEqual(defaults)
  })

  test("approved Desktop updater checks at launch with a legacy opt-out and waits for install approval", async ({
    page,
    openSession,
  }) => {
    await seedBeforeLoad(page, STORAGE_KEYS.settings, { updates: { startup: false }, general: { releaseNotes: true } })
    await seedBeforeLoad(page, "highlights.v1", { version: "0.1.0" })
    const checked: boolean[] = []
    const installed: string[] = []
    await page.exposeFunction("testUpdateCheck", () => {
      checked.push(true)
      return { updateAvailable: true, version: "9.9.9" }
    })
    await page.exposeFunction("testUpdateInstall", (version: string) => {
      installed.push(version)
      return true
    })
    await page.addInitScript(() => {
      const api = window as unknown as {
        testUpdateCheck: () => Promise<{ updateAvailable: true; version: string }>
        testUpdateInstall: (version: string) => Promise<boolean>
      }
      Object.assign(window, {
        ellmgateSettingsTest: {
          checksUpdatesAutomatically: true,
          checkUpdate: api.testUpdateCheck,
          update: api.testUpdateInstall,
          restart: async () => undefined,
        },
      })
    })
    await openSession()
    await expect.poll(() => checked.length).toBe(1)
    const install = page.getByRole("button", { name: en["updates.ready.install"], exact: true })
    await expect(install).toBeVisible()
    expect(installed).toEqual([])
    await install.click()
    await expect.poll(() => installed).toEqual(["9.9.9"])

    const dialog = await openSettingsDialog(page)
    await expect(dialog.getByRole("heading", { name: "Updates", exact: true })).toHaveCount(0)
    await expect(dialog.getByText("Check at launch", { exact: true })).toHaveCount(0)
    await expect(dialog.getByText("Look for updates", { exact: true })).toHaveCount(0)
    await expect(dialog.getByText("What's new", { exact: true })).toHaveCount(0)
  })

  test("Desktop switches read native state and only save a confirmed pin", async ({ page, openSession }) => {
    let autostart = true
    let pinned = false
    let rejectDisable = false
    await page.exposeFunction("testAutostartRead", () => autostart)
    await page.exposeFunction("testAutostartWrite", (enabled: boolean) => void (autostart = enabled))
    await page.exposeFunction("testPinRead", () => pinned)
    await page.exposeFunction("testPinWrite", (enabled: boolean) => {
      if (rejectDisable && !enabled) throw new Error("Window manager rejected the change")
      pinned = enabled
    })
    await page.addInitScript(() => {
      const api = window as unknown as {
        testAutostartRead: () => Promise<boolean>
        testAutostartWrite: (enabled: boolean) => Promise<void>
        testPinRead: () => Promise<boolean>
        testPinWrite: (enabled: boolean) => Promise<void>
      }
      Object.assign(window, {
        ellmgateSettingsTest: {
          isAutostartEnabled: api.testAutostartRead,
          setAutostart: api.testAutostartWrite,
          isAlwaysOnTop: api.testPinRead,
          setAlwaysOnTop: api.testPinWrite,
        },
      })
    })
    await openSession()
    const dialog = await openSettingsDialog(page)
    const launch = switchParts(dialog.locator('[data-action="settings-desktop-autostart"]'))
    const pin = switchParts(dialog.locator('[data-action="settings-desktop-always-on-top"]'))
    await expect.poll(launch.isChecked).toBe(true)
    await launch.flip()
    await expect.poll(launch.isChecked).toBe(false)
    expect(autostart).toBe(false)
    await expect.poll(pin.isDisabled).toBe(false)
    await pin.flip()
    await expect.poll(pin.isChecked).toBe(true)
    await expectStoredSetting(page, ["desktop", "alwaysOnTop"], true)

    rejectDisable = true
    await pin.flip()
    await expect(page.getByText(en["shared.state.requestFailed"], { exact: true })).toBeVisible()
    await expect.poll(pin.isChecked).toBe(true)
    await expectStoredSetting(page, ["desktop", "alwaysOnTop"], true)
    expect(pinned).toBe(true)
  })

  for (const entry of SWITCH_CASES) {
    test(entry.title, async ({ page, openSession }) => {
      await openSession()
      const { control } = await revealSettingsControl(page, entry.control, "Notifications")
      const toggle = switchParts(control)

      expect(await toggle.isChecked()).toBe(entry.initially)
      await toggle.flip()
      await expect.poll(toggle.isChecked).toBe(!entry.initially)
      await expectStoredSetting(page, entry.storedAt, !entry.initially)
    })
  }

  test("the agent sound choice is stored", async ({ page, openSession }) => {
    await openSession()
    const { control } = await revealSettingsControl(page, settingsControl.soundAgent, "Notifications")

    await chooseOption(page, control, 2)
    await expect.poll(() => storedSetting(page, "sounds", "agent")).not.toBe("chime")
  })
})
