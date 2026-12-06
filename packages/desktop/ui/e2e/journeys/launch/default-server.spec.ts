import type { Page } from "@playwright/test"
import { test, expect } from "../../support/harness"
import { dialogs, dismissDialog } from "../../pages/dialogs"
import { chooseMenuItem, dropdownPanel } from "../../pages/menus"
import { dom } from "../../support/dom-hooks"
import { forgetBeforeLoad, readStoredText, STORAGE_KEYS } from "../../support/browser-storage"
import { browserEngineLabel, browserEngineUrl } from "../../support/engine"

function serversPopover(page: Page) {
  const panel = page.locator(dom.popoverPanel).filter({ hasText: "Manage servers" })
  const show = async () => {
    if (await panel.isVisible()) return
    await page.getByRole("button", { name: "Status" }).click()
    await expect(panel).toBeVisible()
  }
  return { panel, show }
}

test("a server marked as default is stored and labelled in both lists", async ({ page, openSession }) => {
  await forgetBeforeLoad(page, STORAGE_KEYS.defaultServerUrl)
  await openSession()
  await expect(page.getByRole("button", { name: "Status" })).toBeVisible()

  const popover = serversPopover(page)
  await popover.show()
  await popover.panel.getByRole("button", { name: "Manage servers" }).click()

  const manager = dialogs(page)
  await expect(manager).toBeVisible()
  const entry = manager.locator(dom.pickerRow).filter({ hasText: browserEngineLabel }).first()
  await expect(entry).toBeVisible()

  const rowMenu = entry.locator(dom.dropdownAnchor).first()
  await expect(rowMenu).toBeVisible()
  await rowMenu.click({ force: true })
  const menu = dropdownPanel(page)
  await expect(menu).toBeVisible()
  await chooseMenuItem(menu, /set as default/i)

  await expect.poll(() => readStoredText(page, STORAGE_KEYS.defaultServerUrl)).toBe(browserEngineUrl)
  await expect(entry.getByText("Default", { exact: true })).toBeVisible()

  await dismissDialog(page, manager)
  await popover.show()

  const listed = popover.panel.locator("button").filter({ hasText: browserEngineLabel }).first()
  await expect(listed).toBeVisible()
  await expect(listed.getByText("Default", { exact: true })).toBeVisible()
})
