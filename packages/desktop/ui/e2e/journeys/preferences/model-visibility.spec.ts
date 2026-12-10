import { test, expect } from "../../support/harness"
import { dismissDialog, escapeAndExpectClosed } from "../../pages/dialogs"
import { firstListedModel, modelRow, openModelPicker, openModelsSettings } from "../../pages/models"
import { dom } from "../../support/dom-hooks"
import { offerTestModels } from "../../support/offered-models"

test.describe("model visibility in settings", () => {
  test.beforeEach(async ({ page, openSession }) => {
    await offerTestModels(page)
    await openSession()
  })

  test("Models tab: switching a model off hides it from the picker", async ({ page }) => {
    const model = await firstListedModel(page)

    const models = await openModelsSettings(page, model.name)
    await expect(models.state).toHaveAttribute("aria-checked", "true")
    await models.flip(false)
    await dismissDialog(page, models.settings)

    const picker = await openModelPicker(page)
    await expect(picker.locator(dom.pickerRow).first()).toBeVisible()
    await expect(modelRow(picker, model.key)).toHaveCount(0)
    await escapeAndExpectClosed(page, picker)
  })

  test("Models tab: switching a model back on restores it to the picker", async ({ page }) => {
    const model = await firstListedModel(page)

    const models = await openModelsSettings(page, model.name)
    await expect(models.state).toHaveAttribute("aria-checked", "true")
    await models.flip(false)
    await models.flip(true)
    await dismissDialog(page, models.settings)

    const picker = await openModelPicker(page)
    await expect(modelRow(picker, model.key)).toBeVisible()
    await escapeAndExpectClosed(page, picker)
  })
})
