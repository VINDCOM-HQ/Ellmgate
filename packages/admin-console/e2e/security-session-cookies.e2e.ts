import { test, expect, type BrowserContext, type Cookie, type Page } from "@playwright/test"
import { CSRF_COOKIE, SECURE_COOKIES, SESSION_COOKIE } from "./helpers/cookie-names"

const EMAIL = (process.env.E2E_ADMIN_EMAIL ?? process.env.E2E_LOCAL_EMAIL ?? "").trim()
const PASSWORD = process.env.E2E_ADMIN_PASSWORD ?? process.env.E2E_LOCAL_PASSWORD ?? ""
const SECURE = SECURE_COOKIES
const EXPECTED_SAME_SITE = SECURE ? "Lax" : "Strict"
const AUTH_COOKIES = [SESSION_COOKIE, CSRF_COOKIE, "__auth", "__refresh"]

type Violation = { readonly directive: string; readonly blocked: string; readonly source: string }

declare global {
  interface Window {
    __cspViolations?: Violation[]
  }
}

async function watchCsp(page: Page): Promise<() => Promise<readonly (Violation | string)[]>> {
  const consoleReports: string[] = []
  page.on("console", (message) => {
    if (/content security policy/i.test(message.text())) consoleReports.push(message.text())
  })
  await page.addInitScript(() => {
    window.__cspViolations = []
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__cspViolations?.push({
        directive: event.violatedDirective,
        blocked: event.blockedURI,
        source: `${event.sourceFile}:${event.lineNumber}`,
      })
    })
  })
  return async () => [...(await page.evaluate(() => window.__cspViolations ?? [])), ...consoleReports]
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
  await page.waitForFunction(() => document.documentElement.dataset.booted === "true")
}

async function authCookies(context: BrowserContext): Promise<Map<string, Cookie>> {
  const cookies = await context.cookies()
  return new Map(cookies.filter((cookie) => AUTH_COOKIES.includes(cookie.name)).map((cookie) => [cookie.name, cookie]))
}

function expectHostOnly(cookie: Cookie | undefined, page: Page): asserts cookie is Cookie {
  expect(cookie).toBeDefined()
  if (!cookie) return
  expect(cookie.domain).toBe(new URL(page.url()).hostname)
  expect(cookie.path).toBe("/")
  expect(cookie.secure).toBe(SECURE)
  expect(cookie.sameSite).toBe(EXPECTED_SAME_SITE)
  expect(cookie.expires).toBeGreaterThan(Date.now() / 1000)
}

test.describe("browser session cookies and CSP", () => {
  test.describe.configure({ timeout: 150_000 })
  test.skip(!EMAIL || !PASSWORD, "Needs an owner login: global setup provides E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD")

  test("sign-in issues host-only session cookies with the configured flags", async ({ page, context }) => {
    const violations = await watchCsp(page)
    await signIn(page)

    const cookies = await authCookies(context)
    const session = cookies.get(SESSION_COOKIE)
    expectHostOnly(session, page)
    expect(session.httpOnly).toBe(true)
    expect(session.value).toMatch(/^[0-9a-f]{64}$/)

    const csrf = cookies.get(CSRF_COOKIE)
    expectHostOnly(csrf, page)
    expect(csrf.httpOnly).toBe(false)
    expect(await page.evaluate(() => document.cookie)).not.toContain(`${SESSION_COOKIE}=`)
    expect(cookies.has("__auth")).toBe(false)
    expect(cookies.has("__refresh")).toBe(false)

    expect(await violations()).toEqual([])
  })

  test("signing in again replaces the session ID", async ({ page, context }) => {
    await signIn(page)
    const first = (await authCookies(context)).get(SESSION_COOKIE)?.value
    const again = await page.evaluate(
      async (credentials) =>
        (
          await fetch("/api/v1/browser-sessions", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ grant: "password", ...credentials }),
          })
        ).status,
      { email: EMAIL, password: PASSWORD },
    )
    expect(again).toBe(201)
    const second = (await authCookies(context)).get(SESSION_COOKIE)?.value
    expect(first).toBeTruthy()
    expect(second).toBeTruthy()
    expect(second).not.toBe(first)
  })

  test("sign-out clears the session cookies and the server forgets the session", async ({ page, context }) => {
    const violations = await watchCsp(page)
    await signIn(page)
    const sessionId = (await authCookies(context)).get(SESSION_COOKIE)?.value ?? ""

    await expect(async () => {
      const openDialog = page.getByRole("dialog")
      if (await openDialog.isVisible()) await openDialog.getByRole("button", { name: "Close" }).click()
      await page.getByRole("button", { name: /^Account menu/ }).click({ timeout: 5_000 })
      await page.getByRole("menuitem", { name: "Sign Out" }).click({ timeout: 5_000 })
      await page.waitForURL((url) => url.pathname === "/login", { timeout: 10_000 })
    }).toPass({ timeout: 60_000 })

    const remaining = await authCookies(context)
    expect([...remaining.keys()]).toEqual([])

    const replay = await page.request.get("/api/v1/getting-started", {
      headers: { Cookie: `${SESSION_COOKIE}=${sessionId}` },
    })
    expect(replay.status()).toBe(401)
    expect(await violations()).toEqual([])
  })

  test("signed-in navigation raises no CSP violations", async ({ page }) => {
    const violations = await watchCsp(page)
    await signIn(page)
    for (const path of ["/getting-started", "/settings", "/license"]) {
      const response = await page.goto(path)
      expect(response?.status() ?? 0).toBeLessThan(400)
      expect(response?.headers()["content-security-policy"] ?? "").toContain("frame-ancestors 'none'")
      await page.waitForLoadState("networkidle")
    }
    expect(await violations()).toEqual([])
  })
})
