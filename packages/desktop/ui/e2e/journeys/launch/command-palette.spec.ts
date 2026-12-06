import { test } from "../../support/harness"
import { escapeAndExpectClosed, openCommandPalette } from "../../pages/dialogs"

test("command palette opens on its shortcut and closes on Escape", async ({ page, openSession }) => {
  await openSession()
  const palette = await openCommandPalette(page)
  await escapeAndExpectClosed(page, palette)
})
