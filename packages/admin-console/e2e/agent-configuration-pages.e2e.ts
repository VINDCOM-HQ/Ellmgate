import { test, expect, type Page } from "@playwright/test"
import { applyAdminSession, hasAdminSession } from "./helpers/auth"

const id = "a1e00000-0000-4000-8000-0000000000e1"
const persona = { id, name: "fixture-persona", description: "Fixture description", specialty: "testing", mode: "all", prompt: "Synthetic fixture instructions", color: "#3498DB", hidden: true, modelStrategy: "routed", model: null, routingRules: [{ model: { providerId: "fixture", modelId: "chat" }, priority: 3, label: "Fixture route", conditions: [{ type: "file_count", operator: "gte", value: 2 }] }], permission: { read: { "docs/**": "deny" } }, enabled: false }
const command = { id, name: "fixture-command", description: "Fixture description", template: "Synthetic task $ARGUMENTS", agent: "fixture-persona", model: "fixture/chat", subtask: true }
const skill = { id, name: "fixture-skill", description: "Fixture description", content: "Synthetic fixture skill", disabled: true }
const server = { id, name: "fixture-server", description: "Fixture description", type: "remote", url: "https://mcp.example.test/mcp", enabled: false, credentialMode: "tenant_shared", hasTenantCredential: true, tenantCredentialHeader: "Authorization", tenantCredentialScheme: "Bearer", headers: { "X-Version": "fixture" }, secrets: {}, env: {}, oauthClientId: null }
const cases = [
  { route: "personas", fixture: persona, field: "#persona-description", save: "Save changes", nav: "Persona configuration sections" },
  { route: "commands", fixture: command, field: "#cmd-description", save: "Save changes", nav: "Command configuration sections" },
  { route: "skills", fixture: skill, field: "#skill-description", save: "Save changes", nav: "Skill configuration sections" },
  { route: "mcp-servers", fixture: server, field: "#mcp-description", save: "Update Server", nav: "MCP server configuration sections" },
] as const

type Write = { method: string; body: Record<string, unknown> }
async function fixtures(page: Page, selected: typeof cases[number], writes: Write[], reject = false) {
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const target = `/api/v1/${selected.route}`
    if (path === target || path === `${target}/${id}`) {
      if (request.method() !== "GET") {
        writes.push({ method: request.method(), body: request.postDataJSON() })
        await route.fulfill({ status: reject ? 400 : 200, json: reject ? { error: { message: "Fixture save rejected" } } : { data: selected.fixture } })
      } else await route.fulfill({ json: { data: path === target ? [selected.fixture] : selected.fixture } })
      return
    }
    if (request.method() !== "GET") { await route.abort(); return }
    if (path === "/api/v1/models") { await route.fulfill({ json: { data: [{ providerId: "fixture", modelId: "chat", enabled: true }] } }); return }
    if (path === "/api/v1/personas") { await route.fulfill({ json: { data: [persona] } }); return }
    await route.continue()
  })
}

test.beforeEach(async ({ context }) => {
  test.skip(!hasAdminSession(), "Requires an authenticated isolated browser session")
  await applyAdminSession(context)
})

for (const item of cases) {
  test(`${item.route}: direct create, section navigation and clean cancel`, async ({ page }) => {
    const writes: Write[] = []
    await fixtures(page, item, writes)
    await page.goto(`/${item.route}/new`)
    const nav = page.getByRole("navigation", { name: item.nav })
    await expect(nav).toBeVisible()
    await expect(page.getByRole("dialog")).toHaveCount(0)
    for (const button of await nav.getByRole("button").all()) {
      await button.click()
      await expect(button).toHaveAttribute("aria-pressed", "true")
    }
    await page.getByRole("button", { name: "Cancel", exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/${item.route}$`))
    expect(writes).toEqual([])
  })

  test(`${item.route}: narrow edit protects drafts and preserves options on save`, async ({ page }) => {
    const writes: Write[] = []
    await fixtures(page, item, writes)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`/${item.route}/${id}`)
    await expect(page.locator(item.field)).toHaveValue("Fixture description")
    await page.locator(item.field).fill("Updated synthetic description")
    if (item.route !== "mcp-servers") page.once("dialog", (dialog) => dialog.dismiss())
    await page.getByRole("button", { name: "Cancel", exact: true }).click()
    if (item.route === "mcp-servers") await page.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click()
    await expect(page.locator(item.field)).toHaveValue("Updated synthetic description")
    const nav = page.getByRole("navigation", { name: item.nav })
    for (const button of await nav.getByRole("button").all()) {
      await button.click()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    }
    await page.getByRole("button", { name: item.save, exact: true }).click()
    await expect.poll(() => writes.length).toBe(1)
    expect(writes[0]?.method).toBe("PATCH")
    expect(writes[0]?.body.description).toBe("Updated synthetic description")
    if (item.route === "personas") expect(writes[0]?.body).toMatchObject({ specialty: "testing", mode: "all", prompt: persona.prompt, routingRules: persona.routingRules, permission: persona.permission, hidden: true, enabled: false })
    if (item.route === "commands") expect(writes[0]?.body).toMatchObject({ template: command.template, agent: command.agent, model: command.model, subtask: true })
    if (item.route === "skills") expect(writes[0]?.body).toMatchObject({ content: skill.content, disabled: true })
    if (item.route === "mcp-servers") {
      expect(writes[0]?.body).toMatchObject({ enabled: false, credentialMode: "tenant_shared" })
      expect(writes[0]?.body.tenantCredential).toBeUndefined()
      expect(writes[0]?.body.secrets).toBeUndefined()
    }
    await expect(page).toHaveURL(new RegExp(`/${item.route}$`))
  })

  test(`${item.route}: a rejected save retains the draft`, async ({ page }) => {
    const writes: Write[] = []
    await fixtures(page, item, writes, true)
    await page.goto(`/${item.route}/${id}`)
    await expect(page.locator(item.field)).toHaveValue("Fixture description")
    await page.locator(item.field).fill("Rejected synthetic description")
    await page.getByRole("button", { name: item.save, exact: true }).click()
    await expect.poll(() => writes.length).toBe(1)
    await expect(page.locator(item.field)).toHaveValue("Rejected synthetic description")
    await expect(page).toHaveURL(new RegExp(`/${id}$`))
  })
}

test("skill upload populates content and protects the imported draft", async ({ page }) => {
  const writes: Write[] = []
  await fixtures(page, cases[2], writes)
  await page.goto("/skills/new")
  await page.locator("#skill-file").setInputFiles({ name: "fixture.md", mimeType: "text/markdown", buffer: Buffer.from("---\nname: uploaded-fixture\ndescription: Synthetic description\n---\nSynthetic uploaded instructions") })
  await expect(page.locator("#skill-name")).toHaveValue("uploaded-fixture")
  await expect(page.locator("#skill-description")).toHaveValue("Synthetic description")
  await page.getByRole("button", { name: "Skill content", exact: true }).click()
  await expect(page.locator("#skill-content")).toHaveValue("Synthetic uploaded instructions")
  page.once("dialog", (dialog) => dialog.dismiss())
  await page.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(page.locator("#skill-content")).toHaveValue("Synthetic uploaded instructions")
  expect(writes).toEqual([])
})
