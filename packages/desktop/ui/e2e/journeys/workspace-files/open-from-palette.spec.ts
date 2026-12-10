import { test, expect } from "../../support/harness"
import { openCommandPalette, searchBox } from "../../pages/dialogs"
import { composerForm } from "../../pages/composer"
import { choosePickerRow } from "../../pages/pickers"
import { fileSearchAnswered } from "../../support/file-search"

const QUERY = "package.json"

test("picking a file in the palette attaches it to the prompt", async ({ page, openSession }) => {
  await openSession()

  const palette = await openCommandPalette(page)
  const searched = fileSearchAnswered(page, QUERY)
  await searchBox(palette).fill(QUERY)
  await searched
  await choosePickerRow(palette, { keyPrefix: "file:" })
  await expect(palette).toHaveCount(0)

  await expect(composerForm(page).getByText(QUERY, { exact: true }).first()).toBeVisible()
})
