import { test, expect } from "../../support/harness"
import { openCommandPalette, searchBox } from "../../pages/dialogs"
import { choosePickerRow } from "../../pages/pickers"
import { dom } from "../../support/dom-hooks"

test("picking a file in the palette attaches it to the prompt", async ({ page, openSession }) => {
  await openSession()

  const palette = await openCommandPalette(page)
  await searchBox(palette).fill("package.json")
  await choosePickerRow(palette, { keyPrefix: "file:" })
  await expect(palette).toHaveCount(0)

  await expect(page.locator(dom.composer).getByText("package.json").first()).toBeVisible()
})
