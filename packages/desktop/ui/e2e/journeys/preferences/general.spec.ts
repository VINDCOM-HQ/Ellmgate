import type { Page } from "@playwright/test"
import { test, expect } from "../../support/harness"
import { dismissDialog, openSettingsTab } from "../../pages/dialogs"
import { chooseOption, expectStoredSetting, revealSettingsControl, switchParts } from "../../pages/settings"
import { settingsControl } from "../../support/dom-hooks"
import { readStoredJson, seedBeforeLoad, STORAGE_KEYS, storedSetting } from "../../support/browser-storage"
import { valueAt } from "../../support/json-path"
import { de, en } from "../../support/ui-strings"

const MONO_FONT_VARIABLE = "--type-mono"

function rootElement(page: Page) {
  return page.locator("html")
}

async function monoFontFamily(page: Page): Promise<string> {
  return page.evaluate((name) => getComputedStyle(document.documentElement).getPropertyValue(name), MONO_FONT_VARIABLE)
}

type SwitchCase = {
  readonly title: string
  readonly control: string
  readonly initially: boolean
  readonly storedAt: readonly string[]
  readonly skipWhenDisabled?: boolean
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
  {
    title: "checking for updates on startup can be switched off",
    control: settingsControl.updatesOnStartup,
    initially: true,
    storedAt: ["updates", "startup"],
    skipWhenDisabled: true,
  },
  {
    title: "release notes can be switched off",
    control: settingsControl.releaseNotes,
    initially: true,
    storedAt: ["general", "releaseNotes"],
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
    const heading = dialog.getByRole("heading", { level: 2 })
    await expect(heading).toHaveText("General")

    await chooseOption(page, control, "Deutsch")
    await expect(heading).toHaveText(de["preferences.page.general"])

    await chooseOption(page, control, "English")
    await expect(heading).toHaveText("General")
  })

  test("the colour scheme choice is applied to the document", async ({ page, openSession }) => {
    await openSession()
    const { control } = await revealSettingsControl(page, settingsControl.colorScheme)

    for (const [label, scheme] of [
      ["Dark", "dark"],
      ["Light", "light"],
    ] as const) {
      await chooseOption(page, control, label)
      await expect(rootElement(page)).toHaveAttribute("data-color-scheme", scheme)
    }
  })

  test("the palette choice is stored and applied to the document", async ({ page, openSession }) => {
    await openSession()
    const { control } = await revealSettingsControl(page, settingsControl.palette)

    await chooseOption(page, control, "Amber")
    await page.keyboard.press("Escape")

    await expect
      .poll(async () => valueAt(await readStoredJson(page, STORAGE_KEYS.appearance), ["palette"]))
      .toBe("amber")
    await expect(rootElement(page)).toHaveAttribute("data-palette", "amber")
  })

  test("the font choice is stored and changes the mono font variable", async ({ page, openSession }) => {
    await openSession()
    const { control } = await revealSettingsControl(page, settingsControl.font)

    const defaultFont = await monoFontFamily(page)
    expect(defaultFont).toContain("IBM Plex Mono")

    await chooseOption(page, control, 2)

    await expect.poll(() => storedSetting(page, "appearance", "font")).not.toBe("ibm-plex-mono")
    await expect.poll(() => monoFontFamily(page)).not.toBe(defaultFont)
  })

  for (const entry of SWITCH_CASES) {
    test(entry.title, async ({ page, openSession }) => {
      await openSession()
      const { control } = await revealSettingsControl(page, entry.control)
      const toggle = switchParts(control)

      if (entry.skipWhenDisabled && (await toggle.isDisabled())) {
        test.skip()
        return
      }

      expect(await toggle.isChecked()).toBe(entry.initially)
      await toggle.flip()
      await expect.poll(toggle.isChecked).toBe(!entry.initially)
      await expectStoredSetting(page, entry.storedAt, !entry.initially)
    })
  }

  test("the agent sound choice is stored", async ({ page, openSession }) => {
    await openSession()
    const { control } = await revealSettingsControl(page, settingsControl.soundAgent)

    await chooseOption(page, control, 2)
    await expect.poll(() => storedSetting(page, "sounds", "agent")).not.toBe("chime")
  })
})
