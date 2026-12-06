import { test, expect } from "@playwright/test"

test.describe("observability routes", () => {
  test("login page loads", async ({ page }) => {
    await page.goto("/login")
    await expect(page).toHaveURL(/\/login/)
    await expect(page.locator("body")).toBeVisible()
  })

  test("service logs requires authentication", async ({ page }) => {
    await page.goto("/observability/logs")
    await expect(page).toHaveURL(/\/login/)
  })

  test("alerts requires authentication", async ({ page }) => {
    await page.goto("/observability/alerts")
    await expect(page).toHaveURL(/\/login/)
  })

  test("trace detail route requires authentication", async ({ page }) => {
    await page.goto("/observability/traces/00000000-0000-4000-8000-000000000001")
    await expect(page).toHaveURL(/\/login/)
  })
})
