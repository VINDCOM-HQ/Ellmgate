import { test, expect } from "../../support/harness"
import { openStatusPopover, statusTab, visibleTabPanel } from "../../pages/status"

test.describe("status popover", () => {
  test.beforeEach(async ({ openSession }) => {
    await openSession()
  })

  test("status popover lists the servers and MCP tabs", async ({ page }) => {
    const popover = await openStatusPopover(page)
    for (const tab of ["servers", "mcp"] as const) {
      await expect(statusTab(popover, tab)).toBeVisible()
    }
    await page.keyboard.press("Escape")
    await expect(popover).toHaveCount(0)
  })

  test("status popover starts on the servers tab with the current server", async ({ page }) => {
    const popover = await openStatusPopover(page)
    await expect(statusTab(popover, "servers")).toHaveAttribute("aria-selected", "true")
    await expect(popover.locator('[role="tabpanel"]').first().locator("button").first()).toBeVisible()
  })

  test("status popover switches to the MCP tab", async ({ page }) => {
    const popover = await openStatusPopover(page)
    const trigger = statusTab(popover, "mcp")
    await trigger.click()
    await expect(trigger).toHaveAttribute("aria-selected", "true")
    await expect(visibleTabPanel(popover)).toBeVisible()
  })

  test("Escape closes the status popover", async ({ page }) => {
    const popover = await openStatusPopover(page)
    await expect(popover).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(popover).toHaveCount(0)
  })

  test("clicking outside closes the status popover", async ({ page }) => {
    const popover = await openStatusPopover(page)
    await expect(popover).toBeVisible()
    await page.getByRole("main").click({ position: { x: 5, y: 5 } })
    await expect(popover).toHaveCount(0)
  })
})
