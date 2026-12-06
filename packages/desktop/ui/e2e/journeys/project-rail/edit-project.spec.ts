import type { Locator, Page } from "@playwright/test"
import { test, expect } from "../../support/harness"
import { dialogs } from "../../pages/dialogs"
import { openProjectHeaderMenu, projectHeader } from "../../pages/projects"
import { openSidebar } from "../../pages/sidebar"
import { en } from "../../support/ui-strings"

const STARTUP_LABEL = en["projectEdit.setupScript"]
const WIDE_DESKTOP = { width: 1400, height: 800 }

async function openEditProjectDialog(page: Page) {
  const menu = await openProjectHeaderMenu(page)
  const editEntry = menu.getByRole("menuitem", { name: "Edit" }).first()
  await expect(editEntry).toBeVisible()
  await editEntry.click({ force: true })

  const form = dialogs(page)
  await expect(form).toBeVisible()
  await expect(form.getByRole("heading", { level: 2, name: en["projectEdit.heading"], exact: true })).toBeVisible()
  return form
}

async function expectFormValues(form: Locator, values: { name: string; startup: string }) {
  await expect(form.getByLabel("Name")).toHaveValue(values.name)
  await expect(form.getByLabel(STARTUP_LABEL)).toHaveValue(values.startup)
}

async function submitAndClose(form: Locator, button: "Save" | "Cancel") {
  await form.getByRole("button", { name: button }).click()
  await expect(form).toHaveCount(0)
}

test("editing a project saves its name and setup script", async ({ page, inScratchProject }) => {
  await page.setViewportSize(WIDE_DESKTOP)

  await inScratchProject(async () => {
    await openSidebar(page)
    const suffix = crypto.randomUUID().slice(0, 8)
    const values = { name: `e2e project ${suffix}`, startup: `echo e2e_${suffix}` }

    const form = await openEditProjectDialog(page)
    await form.getByLabel("Name").fill(values.name)
    await form.getByLabel(STARTUP_LABEL).fill(values.startup)
    await submitAndClose(form, "Save")

    await expect(projectHeader(page).first()).toContainText(values.name)

    const reopened = await openEditProjectDialog(page)
    await expectFormValues(reopened, values)
    await submitAndClose(reopened, "Cancel")
  })
})
