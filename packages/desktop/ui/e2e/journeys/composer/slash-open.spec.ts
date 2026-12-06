import { test, expect } from "../../support/harness"
import { runSlashCommand } from "../../pages/composer"
import { escapeAndExpectClosed, searchBox } from "../../pages/dialogs"

test("the /open slash command shows the file picker", async ({ page, openSession }) => {
  await openSession()

  const filePicker = await runSlashCommand(page, "/open", "files:find")
  await expect(searchBox(filePicker)).toBeVisible()
  await escapeAndExpectClosed(page, filePicker)
})
