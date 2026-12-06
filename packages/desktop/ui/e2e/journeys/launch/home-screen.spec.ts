import { test, expect } from "../../support/harness"
import { dialogs, searchBox } from "../../pages/dialogs"
import { browserEngineLabel } from "../../support/engine"
import { en } from "../../support/ui-strings"

test.describe("home screen", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/")
  })

  test("home screen offers open-project and server entry points", async ({ page }) => {
    await expect(page.getByRole("button", { name: en["run.project.pick"] }).first()).toBeVisible()
    await expect(page.getByRole("button", { name: browserEngineLabel })).toBeVisible()
  })

  test("the server button on home opens the server picker", async ({ page }) => {
    const serverButton = page.getByRole("button", { name: browserEngineLabel })
    await expect(serverButton).toBeVisible()
    await serverButton.click()

    const picker = dialogs(page)
    await expect(picker).toBeVisible()
    await expect(searchBox(picker)).toBeVisible()
  })
})
