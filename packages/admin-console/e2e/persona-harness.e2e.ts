import { test, expect, type Page } from "@playwright/test"
import { applyAdminSession, hasAdminSession } from "./helpers/auth"
import { CSRF_COOKIE } from "./helpers/cookie-names"
import { openHydrated } from "./helpers/navigation"

type Reply = { status: number; body: { data?: unknown } }

const suffix = Date.now().toString(36)
const personaName = `e2e-harness-${suffix}`

async function api(page: Page, method: string, path: string, body?: unknown): Promise<Reply> {
  return page.evaluate(
    async ({ method, path, body, csrfCookie }) => {
      const token = document.cookie
        .split("; ")
        .find((entry) => entry.startsWith(`${csrfCookie}=`))
        ?.slice(csrfCookie.length + 1)
      const response = await fetch(path, {
        method,
        headers: { "content-type": "application/json", ...(token ? { "x-csrf-token": decodeURIComponent(token) } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const text = await response.text()
      return { status: response.status, body: text ? JSON.parse(text) : {} }
    },
    { method, path, body, csrfCookie: CSRF_COOKIE },
  )
}

async function personaByName(page: Page): Promise<Record<string, unknown> | undefined> {
  const reply = await api(page, "GET", "/api/v1/personas")
  return (reply.body.data as Record<string, unknown>[]).find((row) => row.name === personaName)
}

test.describe.configure({ mode: "serial" })

test.beforeEach(async ({ context }) => {
  test.skip(!hasAdminSession(), "Requires an authenticated isolated browser session")
  await applyAdminSession(context)
})

test.afterAll(async ({ browser }) => {
  if (!hasAdminSession()) return
  const context = await browser.newContext()
  await applyAdminSession(context)
  const page = await context.newPage()
  await page.goto("/personas")
  const persona = await personaByName(page)
  if (persona) await api(page, "DELETE", `/api/v1/personas/${String(persona.id)}`)
  await api(page, "PUT", "/api/v1/personas/availability/code-review", { availability: null })
  await api(page, "PUT", "/api/v1/personas/improvement-policy", { improvementPolicy: null })
  await context.close()
})

test("an admin creates a custom persona with a harness and an availability", async ({ page }) => {
  await page.goto("/personas/new")
  const nav = page.getByRole("navigation", { name: "Persona configuration sections" })
  await page.locator("#persona-name").fill(personaName)
  await nav.getByRole("button", { name: "System prompt" }).click()
  await page.locator("#persona-prompt").fill("Help the HR team with policy questions.")

  await nav.getByRole("button", { name: "Harness" }).click()
  await expect(page.getByText("A harness only narrows. Policy still decides every tool call")).toBeVisible()
  await page.getByRole("switch", { name: "Give this persona its own harness" }).click()
  await page.locator("#harness-working-rules").fill("Answer from the handbook only.")
  await page.getByRole("radio", { name: "Only these tools" }).check()
  await page.locator("#harness-tool-set").fill("read")
  await page.locator("#harness-tool-set").press("Enter")
  await page.locator("#harness-tool-set").fill("mcp:*")
  await page.getByRole("button", { name: "Add", exact: true }).first().click()
  await page.getByRole("button", { name: "+ Add check script" }).click()
  await page.locator("#harness-script-0-name").fill("lint")
  await page.locator("#harness-script-0-content").fill("bun run lint")
  await page.locator("#harness-max-steps").fill("50")

  await nav.getByRole("button", { name: "Availability" }).click()
  await page.getByRole("radio", { name: "Only these apps" }).check()
  await page.getByText("Desktop", { exact: true }).click()
  await page.getByText("Terminal (TUI)", { exact: true }).click()

  await page.getByRole("button", { name: "Create persona" }).click()
  await expect(page).toHaveURL(/\/personas$/)

  const persona = await personaByName(page)
  expect(persona?.harness).toMatchObject({
    version: 1,
    workingRules: "Answer from the handbook only.",
    toolSet: ["read", "mcp:*"],
    limits: { maxSteps: 50 },
    checkScripts: [{ name: "lint", interpreter: "sh", content: "bun run lint" }],
  })
  const digest = (persona?.harness as { checkScripts: { digest: string }[] }).checkScripts[0]?.digest
  expect(digest).toMatch(/^[a-f0-9]{64}$/)
  expect(persona?.availability).toEqual({ apps: ["desktop", "tui"] })
})

test("an admin edits the harness, and a client-side check stops a value the engine refuses", async ({ page }) => {
  await page.goto("/personas")
  await page.getByRole("link", { name: personaName }).click()
  const nav = page.getByRole("navigation", { name: "Persona configuration sections" })
  await nav.getByRole("button", { name: "Harness" }).click()
  await page.locator("#harness-script-0-name").fill("Lint Script")
  await page.getByRole("button", { name: "Save changes" }).click()
  await expect(page.getByRole("alert").filter({ hasText: "lowercase letters, digits and hyphens" })).toBeVisible()
  await expect(page).toHaveURL(/\/personas\/[0-9a-f-]+$/)
  await page.locator("#harness-script-0-name").fill("lint")
  await page.locator("#harness-max-steps").fill("120")
  await page.locator("#harness-working-rules").fill("Answer from the handbook. Say when you are unsure.")
  await page.getByRole("button", { name: "Save changes" }).click()
  await expect(page).toHaveURL(/\/personas$/)
  const persona = await personaByName(page)
  expect(persona?.harness).toMatchObject({ version: 2, limits: { maxSteps: 120 } })
})

test("an admin chooses where a built-in agent without a persona row is available", async ({ page }) => {
  await page.goto("/personas")
  await page.getByTestId("built-in-agents-card").getByRole("link", { name: "Code review" }).click()
  await expect(page.getByRole("heading", { name: "Code review" })).toBeVisible()
  await expect(page.getByText("Ships with the engine and cannot be edited.")).toBeVisible()
  await expect(page.locator("#harness-working-rules")).toHaveCount(0)
  await page.getByRole("radio", { name: "Only these apps" }).check()
  await page.getByText("VS Code", { exact: true }).click()
  await page.getByTestId("save-built-in-availability").click()
  await expect(page.getByText("Now: VS Code; Everyone.")).toBeVisible()
  const reply = await api(page, "GET", "/api/v1/personas/availability/code-review")
  expect(reply.body.data).toEqual({ name: "code-review", availability: { apps: ["vscode"] } })
})

test("an admin targets the improvement loop at selected agents with lessons on", async ({ page }) => {
  await openHydrated(page, "/personas")
  const card = page.getByTestId("improvement-card")
  await card.getByRole("switch", { name: "Let agents improve how they work on a task" }).click()
  await card.getByRole("radio", { name: "Only these agents" }).check()
  await card.getByText(personaName, { exact: true }).click()
  await card.getByRole("switch", { name: "Keep lessons" }).click()
  await card.getByTestId("save-improvement").click()
  await expect(page.getByText("Saved the improvement settings.")).toBeVisible()
  const reply = await api(page, "GET", "/api/v1/personas/improvement-policy")
  expect(reply.body.data).toEqual({ policy: { agents: [personaName], lessons: true } })
})

test("the harness editor says depth and parallel limits count from this persona", async ({ page }) => {
  await page.goto("/personas")
  await page.getByRole("link", { name: personaName }).click()
  const nav = page.getByRole("navigation", { name: "Persona configuration sections" })
  await nav.getByRole("button", { name: "Harness" }).click()
  await page.getByRole("switch", { name: "Set delegation for this persona" }).click()
  await expect(page.getByLabel("Levels below this persona")).toBeVisible()
  await expect(page.getByText("Counted from this persona, not from the top.")).toBeVisible()
  await expect(page.getByLabel("Its sub-agents at once")).toBeVisible()
})

test("an admin sees a persona's spend, usage and trigger results", async ({ page }) => {
  await page.goto("/personas")
  await expect(page.getByRole("columnheader", { name: "Spend, 30 days" })).toBeVisible()
  await page.getByRole("link", { name: personaName }).click()
  const activity = page.getByTestId("persona-activity")
  await expect(activity.getByRole("heading", { name: "Usage" })).toBeVisible()
  await expect(activity.getByText(`No usage recorded for ${personaName} in the last 30 days.`)).toBeVisible()
  await expect(activity.getByRole("heading", { name: "Trigger results" })).toBeVisible()
  await expect(activity.getByText("This harness has no triggers.")).toBeVisible()
  await activity.getByRole("link", { name: "Open in the audit log" }).click()
  await expect(page).toHaveURL(/\/audit-log\?activity=harness_triggers$/)
  await expect(page.getByRole("button", { name: "Activity: Harness triggers" })).toBeVisible()
})

test("a built-in agent's page shows its usage beside the availability summary", async ({ page }) => {
  await page.goto("/personas/built-in/plan")
  await expect(page.getByTestId("built-in-usage-summary")).toContainText("Last 30 days:")
  await expect(page.getByTestId("persona-usage").getByRole("heading", { name: "Usage" })).toBeVisible()
})

test("the usage page groups spend by persona and says what is not attributed", async ({ page }) => {
  await openHydrated(page, "/usage")
  await page.getByRole("button", { name: /Group by/ }).click()
  await page.getByRole("option", { name: "Persona" }).click()
  await page.getByRole("button", { name: "Apply" }).click()
  await expect(page.getByTestId("usage-persona-note")).toContainText("their attribution is client-reported, not verified")
})
