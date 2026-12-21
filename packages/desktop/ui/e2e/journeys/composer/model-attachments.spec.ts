import { test, expect } from "../../support/harness"
import { composer, composerForm, sendButton } from "../../pages/composer"
import { dom } from "../../support/dom-hooks"
import { choosePickerRow } from "../../pages/pickers"
import { searchBox } from "../../pages/dialogs"
import { offeredProviderList, offerTestModels } from "../../support/offered-models"
import { TEST_MODELS } from "../../support/test-models"

function fixture() {
  const catalogue = offeredProviderList()
  const vision = catalogue.data[0]!.models[1]!
  vision.capabilities = { ...vision.capabilities, attachments: true, input: { ...vision.capabilities.input, image: true } }
  return catalogue
}

test("attachment picker and staged uploads follow the selected model", async ({ page, openSession }) => {
  await offerTestModels(page, fixture())
  await openSession()
  const form = composerForm(page)
  const attach = form.getByRole("button", { name: "Attach a file" })
  const pickerInput = form.locator('input[type="file"]')

  async function choose(from: number, to: number) {
    await form.getByRole("button", { name: TEST_MODELS[from]!.name, exact: true }).click()
    const picker = page.getByRole("dialog", { name: "Pick a model" })
    const model = TEST_MODELS[to]!
    await searchBox(picker).fill(model.id)
    const row = picker.locator(dom.pickerRow).filter({ hasText: model.name }).first()
    await expect(row).toBeVisible()
    const key = await row.getAttribute("data-key")
    if (!key) throw new Error("Missing model picker key")
    await choosePickerRow(picker, { key })
    await expect(picker).toHaveCount(0)
  }

  await expect(attach).toHaveCount(0)
  await choose(0, 1)
  await expect(attach).toBeVisible()
  await expect(pickerInput).toHaveAttribute("accept", "image/png,image/jpeg,image/gif,image/webp")
  await pickerInput.setInputFiles({ name: "shot.png", mimeType: "image/png", buffer: Buffer.from("iVBORw0KGgo=", "base64") })
  await expect(form.getByRole("button", { name: "Remove this attachment" })).toBeVisible()

  await choose(1, 0)
  await expect(attach).toHaveCount(0)
  await expect(pickerInput).toHaveCount(0)
  await expect(form.getByRole("status").filter({ hasText: "Some attachments are unsupported" })).toBeVisible()
  await expect(sendButton(page)).toBeDisabled()
  await composer(page).press("Enter")
  await expect(form.getByRole("button", { name: "Remove this attachment" })).toBeVisible()

  await choose(0, 1)
  await expect(form.getByRole("status").filter({ hasText: "Some attachments are unsupported" })).toHaveCount(0)
  await expect(form.getByRole("button", { name: "Remove this attachment" })).toBeVisible()
})
