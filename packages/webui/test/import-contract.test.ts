import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "bun:test"

const APP_SHELL_FILES = [
  "app.tsx",
  "components/app-sidebar.tsx",
  "hooks/use-composer-catalogue.ts",
  "hooks/use-prompt-send.ts",
  "hooks/use-session-list.ts",
  "hooks/use-sidebar-layout.ts",
]
const appSource = APP_SHELL_FILES.map((file) => readFileSync(join(import.meta.dir, "../src", file), "utf8")).join("\n")
const menuSource = readFileSync(join(import.meta.dir, "../src/components/composer-add-menu.tsx"), "utf8")

describe("webui import contract", () => {
  it("does not import removed capture-screenshot module", () => {
    expect(appSource).not.toContain("capture-screenshot")
    expect(appSource).not.toContain("captureDisplayToPngFile")
    expect(appSource).not.toContain("captureDisplayErrorMessage")
  })
})

describe("MCP servers are managed only in the admin console", () => {
  const hookSource = readFileSync(join(import.meta.dir, "../src/hooks/use-mcp-servers.ts"), "utf8")

  it("offers no per-user MCP sign-in from the WebUI", () => {
    for (const source of [appSource, menuSource, hookSource]) {
      expect(source).not.toContain("authoriseMcpServer")
      expect(source).not.toContain("openMcpLaunchWindow")
      expect(source).not.toContain("startMcpAuthorisation")
    }
  })

  it("offers no revocation of a signed-in MCP account from the WebUI", () => {
    for (const source of [appSource, menuSource, hookSource]) {
      expect(source).not.toContain("revokeMcpCredential")
      expect(source).not.toContain("/api/v1/mcp-credentials")
      expect(source).not.toContain("Your signed-in accounts")
    }
  })

  it("opens no admin console page from the composer", () => {
    expect(menuSource).not.toContain("window.open")
    expect(appSource).not.toContain("window.open")
    expect(appSource).not.toContain("openAdminConsolePath")
  })

  it("reads the per-user inventory rather than the tenant registry", () => {
    const inventorySource = readFileSync(join(import.meta.dir, "../src/api/fetch-mcp-servers.ts"), "utf8")

    expect(inventorySource).toContain("/api/v1/mcp-inventory")
    expect(inventorySource).not.toContain("/v1/mcp-servers")
    expect(hookSource).not.toMatch(/\/v1\/mcp-servers["`?]/)
  })

  it("refreshes the inventory on focus rather than on a timer", () => {
    expect(hookSource).toContain("visibilitychange")
    expect(hookSource).not.toContain("setInterval")
    expect(hookSource).not.toContain("setTimeout")
  })
})
