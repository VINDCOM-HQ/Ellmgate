import { test, expect, type Page } from "@playwright/test"

const EMAIL = (process.env.E2E_ADMIN_EMAIL ?? process.env.E2E_LOCAL_EMAIL ?? "").trim()
const PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? process.env.E2E_LOCAL_PASSWORD ?? ""
const KEY_REQUIRED = "License key is required"

declare global {
  interface Window {
    __sameDocument?: boolean
  }
}

async function openHydrated(page: Page, path: string): Promise<void> {
  await expect(async () => {
    await page.goto(path, { waitUntil: "networkidle" })
    await page.waitForFunction(() => document.documentElement.dataset.booted === "true", undefined, {
      timeout: 5_000,
    })
  }).toPass({ timeout: 45_000 })
}

async function signIn(page: Page): Promise<void> {
  await openHydrated(page, "/login")
  await page.getByLabel(/email/i).fill(EMAIL)
  await page.getByLabel(/password/i).fill(PASSWORD)
  await page.getByRole("button", { name: /sign in/i }).click()
  await page.waitForURL((url) => url.pathname !== "/login")
}

test.describe("enhanced form action failures", () => {
  test.describe.configure({ timeout: 150_000 })
  test.skip(!EMAIL || !PASSWORD, "Needs an owner login: global setup provides E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD")

  test("a fail(400) answers 400, renders the action's error and keeps the page", async ({ page }) => {
    await signIn(page)
    await openHydrated(page, "/license")
    await page.evaluate(() => {
      window.__sameDocument = true
    })

    await page.getByRole("button", { name: "Already have a license key?" }).click()
    await page.getByLabel("Enterprise license key").fill("   ")
    const submit = page.getByRole("button", { name: "Activate Enterprise license" })
    await expect(submit).toBeEnabled()

    const [response] = await Promise.all([
      page.waitForResponse(
        (candidate) => candidate.request().method() === "POST" && candidate.url().endsWith("?/activate"),
      ),
      submit.click(),
    ])

    expect(response.status()).toBe(400)
    await expect(page.getByText(KEY_REQUIRED)).toBeVisible()
    expect(new URL(page.url()).pathname).toBe("/license")
    expect(await page.evaluate(() => window.__sameDocument)).toBe(true)
    await expect(page.getByRole("button", { name: "Activate Enterprise license" })).toBeVisible()
  })
})
