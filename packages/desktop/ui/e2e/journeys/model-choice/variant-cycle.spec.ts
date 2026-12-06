import type { Locator } from "@playwright/test"
import { test, expect } from "../../support/harness"
import { dom } from "../../support/dom-hooks"

async function advanceVariant(button: Locator) {
  const label = (await button.innerText()).trim()
  await button.click()
  await expect(button).not.toHaveText(label)
}

test("the variant button cycles the model variant label", async ({ page, openSession }) => {
  await openSession()
  await page.addStyleTag({ content: `${dom.variantCycle} { display: inline-block !important; }` })

  const cycle = page.locator(dom.variantCycle)
  const available = (await cycle.count()) > 0
  test.skip(!available, "current model has no variants")
  if (!available) return

  await expect(cycle).toBeVisible()
  await advanceVariant(cycle)
  await advanceVariant(cycle)
})
