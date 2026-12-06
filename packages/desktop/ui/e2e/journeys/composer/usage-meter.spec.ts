import { test, expect } from "../../support/harness"
import { dom } from "../../support/dom-hooks"
import { seedUserMessage, uniqueLabel, withSession } from "../../support/sessions"

test("the composer usage meter opens the Context tab", async ({ page, engine, openSession }) => {
  await withSession(engine, uniqueLabel("e2e smoke context"), async ({ id }) => {
    await seedUserMessage(engine, id, "seed context")
    await openSession(id)

    const usageMeter = page
      .locator(dom.button)
      .filter({ has: page.locator(dom.ringMeter).first() })
      .first()
    await expect(usageMeter).toBeVisible()
    await usageMeter.click()

    await expect(page.locator(dom.contentTabs).getByRole("tab", { name: "Context" })).toBeVisible()
  })
})
