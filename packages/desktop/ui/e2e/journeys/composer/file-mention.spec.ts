import { join } from "node:path"
import { test, expect } from "../../support/harness"
import { acceptSuggestion, composer, typeIntoComposer } from "../../pages/composer"
import { fileSearchAnswered } from "../../support/file-search"

const MANIFEST_PATH = join("packages", "desktop", "package.json")
const MANIFEST_MATCH = /packages[\/]+desktop[\/]+\s*package\.json/

test("an @ mention of a file inserts a file pill", async ({ page, openSession }) => {
  await openSession()
  const searched = fileSearchAnswered(page, MANIFEST_PATH)
  await typeIntoComposer(page, `@${MANIFEST_PATH}`)
  await searched
  await acceptSuggestion(page, page.getByRole("button", { name: MANIFEST_MATCH }).first(), "Tab")

  const input = composer(page)
  const filePill = input.locator('[data-type="file"]').first()
  await expect(filePill).toBeVisible()
  await expect(filePill).toHaveAttribute("data-path", MANIFEST_MATCH)

  await page.keyboard.type(" ok")
  await expect(input).toContainText("ok")
})
