import { test, expect } from "../../support/harness"
import { composerForm } from "../../pages/composer"
import { searchBox } from "../../pages/dialogs"
import { describeModelRow, openModelPicker } from "../../pages/models"
import { choosePickerRow } from "../../pages/pickers"
import { dom } from "../../support/dom-hooks"
import { offerTestModels } from "../../support/offered-models"

test("choosing a model in the picker shows it in the composer footer", async ({ page, openSession }) => {
  await offerTestModels(page)
  await openSession()

  const picker = await openModelPicker(page)
  const current = picker.locator(dom.selectedPickerRow).first()
  await expect(current).toBeVisible()

  const alternative = picker.locator(dom.unselectedPickerRow).first()
  const chosen = await describeModelRow((await alternative.count()) > 0 ? alternative : current)

  await searchBox(picker).fill(chosen.modelId)
  await choosePickerRow(picker, { key: chosen.key })
  await expect(picker).toHaveCount(0)

  const footerButton = composerForm(page).locator(dom.button).filter({ hasText: chosen.name }).first()
  await expect(footerButton).toBeVisible()
})
