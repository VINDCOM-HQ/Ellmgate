import { test, expect } from "../../support/harness"
import { composer, typeIntoComposer } from "../../pages/composer"
import { uniqueLabel, withSession } from "../../support/sessions"

test("an existing session opens with a working composer", async ({ page, engine, openSession }) => {
  await withSession(engine, uniqueLabel("e2e smoke"), async ({ id }) => {
    await openSession(id)
    await typeIntoComposer(page, "hello from e2e")
    await expect(composer(page)).toContainText("hello from e2e")
  })
})
