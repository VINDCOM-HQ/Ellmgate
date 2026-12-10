import { test, expect } from "../../support/harness"
import { dismissDialog, escapeAndExpectClosed } from "../../pages/dialogs"
import { firstListedModel, modelRow, openModelPicker, openModelsSettings } from "../../pages/models"
import { dom } from "../../support/dom-hooks"
import { offerTestModels } from "../../support/offered-models"

test("a model switched off in settings is missing from the picker", async ({ page, openSession }) => {
  await offerTestModels(page)
  await openSession()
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
