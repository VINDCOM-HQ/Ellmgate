import { test, expect } from "../../support/harness"
import { captureThemeScreen, useTheme } from "../../pages/appearance"
import { dismissDialog, openCommandPalette, openSettingsTab } from "../../pages/dialogs"
import { dom } from "../../support/dom-hooks"
import { themeRadio } from "../../pages/settings"
import { seedUserMessage, uniqueLabel, withSession } from "../../support/sessions"

const TOUR_THEMES = ["dusk-dark", "dusk-light"] as const
const SETTINGS_SECTIONS = ["General", "Appearance", "Notifications"] as const

for (const theme of TOUR_THEMES) {
  test(`the chat view, sidebar, settings and a dialog render in ${theme}`, async ({ page, engine, openSession }) => {
    test.setTimeout(150_000)
    await page.setViewportSize({ width: 1440, height: 900 })
    await useTheme(page, theme)
    const prompt = `Tidy the release notes for the ${theme} build`
    await withSession(engine, uniqueLabel(`Theme tour ${theme}`), async ({ id }) => {
      await seedUserMessage(engine, id, prompt)
      await openSession(id)
      await expect(page.getByText(prompt).first()).toBeVisible()
      await expect(page.locator(dom.navRail)).toBeVisible()
      await captureThemeScreen(page, theme, "chat")

      for (const section of SETTINGS_SECTIONS) {
        const dialog = await openSettingsTab(page, section)
        await expect(dialog.getByRole("heading", { level: 2, name: section })).toBeVisible()
        await captureThemeScreen(page, theme, `settings-${section.toLowerCase()}`)
        if (section === "Appearance") {
          await dialog.getByRole("button", { name: "Learn more about Theme" }).click()
          await themeRadio(dialog, `High contrast · Light`).scrollIntoViewIfNeeded()
          await captureThemeScreen(page, theme, "settings-appearance-light-row")
        }
        await dismissDialog(page, dialog)
      }

      const palette = await openCommandPalette(page)
      await captureThemeScreen(page, theme, "dialog")
      await dismissDialog(page, palette)
    })
  })
}
