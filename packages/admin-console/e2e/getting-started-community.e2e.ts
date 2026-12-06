import { test, expect, type Page } from "@playwright/test"
import { applyAdminSession, hasAdminSession } from "./helpers/auth"

const MODEL_ID = "11111111-0000-4000-8000-0000000000e2"
const STORED_ENTERPRISE_OPTIONS = { maxOutputTokens: 4096, temperatureDefault: 0.3 }

const storedModel = {
  id: MODEL_ID,
  providerId: "openai",
  modelId: "gpt-e2e-tuned",
  modelType: "llm",
  enabled: true,
  providerConfig: { hasApiKey: true },
  allowedRoleIds: [],
  pricing: null,
  modelOptions: { ...STORED_ENTERPRISE_OPTIONS, reasoning: true },
}

async function openHydrated(page: Page, path: string): Promise<void> {
  await expect(async () => {
    await page.goto(path, { waitUntil: "networkidle" })
    await page.waitForFunction(() => document.documentElement.dataset.booted === "true", undefined, {
      timeout: 5_000,
    })
  }).toPass({ timeout: 45_000 })
}

async function answerGatewayReadiness(page: Page, reachable: boolean): Promise<void> {
  await page.route("**/api/v1/system/gateway-readiness", (route) =>
    route.fulfill({ status: 200, json: { data: { reachable } }, headers: { "cache-control": "no-store" } }),
  )
}

test.describe("getting started and Community model saves", () => {
  test.describe.configure({ timeout: 150_000 })
  test.skip(!hasAdminSession(), "Needs an owner session: global setup provides E2E_ADMIN_SESSION")

  test.beforeEach(async ({ context }) => {
    await applyAdminSession(context)
  })

  test("a platform admin sees the gateway notice while the console cannot reach the gateway", async ({ page }) => {
    await answerGatewayReadiness(page, false)
    await openHydrated(page, "/getting-started")
    const notice = page.getByTestId("gateway-unreachable-notice")
    await expect(notice).toContainText("The console cannot reach the gateway.")
    await expect(notice.getByRole("link", { name: /How to set up the gateway/ })).toHaveAttribute(
      "href",
      "https://docs.ellmgate.ai/deploy/docker-compose/#7-start-the-gateway",
    )
    await expect(page).toHaveURL(/\/getting-started$/)

    await openHydrated(page, "/settings#config-signing")
    await expect(page.getByRole("tab", { name: "Config Signing" })).toHaveAttribute("aria-selected", "true")
    await expect(page.getByTestId("gateway-unreachable-notice")).toBeVisible()
  })

  test("the notice stays hidden once the gateway answers ready", async ({ page }) => {
    await answerGatewayReadiness(page, true)
    const answered = page.waitForResponse("**/api/v1/system/gateway-readiness")
    await openHydrated(page, "/getting-started")
    await answered
    await expect(page.getByTestId("gateway-unreachable-notice")).toHaveCount(0)
  })

  test("the checklist never lists a gateway step", async ({ page }) => {
    const response = await page.request.get("/api/v1/getting-started")
    expect(response.status()).toBe(200)
    expect(response.headers()["cache-control"]).toBe("no-store")
    const body = (await response.json()) as { data: { tasks: Array<{ id: string }> } }
    expect(body.data.tasks.map((task) => task.id)).not.toContain("gateway")
  })

  test("arriving on Getting Started asks for the status once, even when the checklist opens", async ({ page }) => {
    const statusRequests: string[] = []
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/v1/getting-started") statusRequests.push(request.method())
    })
    await openHydrated(page, "/getting-started")
    await expect(page.getByRole("dialog")).toBeVisible()
    await page.waitForLoadState("networkidle")
    expect(statusRequests).toEqual(["GET"])
  })

  test("the readiness answer reaches the browser as a single uncached boolean", async ({ page }) => {
    const response = await page.request.get("/api/v1/system/gateway-readiness")
    expect(response.status()).toBe(200)
    expect(response.headers()["cache-control"]).toBe("no-store")
    const body = (await response.json()) as { data: Record<string, unknown> }
    expect(Object.keys(body.data)).toEqual(["reachable"])
    expect(typeof body.data.reachable).toBe("boolean")
  })

  test("saving a model on Community sends only the basic options and says stored ones are kept", async ({ page }) => {
    await page.route("**/api/v1/models", (route) =>
      route.request().method() === "GET"
        ? route.fulfill({ status: 200, json: { data: [storedModel] } })
        : route.fallback(),
    )
    const sent: unknown[] = []
    await page.route(`**/api/v1/models/${MODEL_ID}`, async (route) => {
      if (route.request().method() !== "PATCH") return route.fallback()
      sent.push(route.request().postDataJSON())
      return route.fulfill({ status: 200, json: { data: storedModel } })
    })

    await openHydrated(page, "/models")
    await page.getByText("gpt-e2e-tuned").first().click()
    await expect(page.getByTestId("stored-model-options-kept")).toContainText("Saving keeps these model options")
    await page.getByRole("button", { name: "Update Model" }).click()

    await expect.poll(() => sent.length).toBe(1)
    const body = sent[0] as { modelOptions: Record<string, unknown> }
    expect(body.modelOptions).toEqual({ reasoning: true })
  })
})
