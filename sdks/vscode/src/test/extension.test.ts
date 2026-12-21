import * as assert from "assert"
import * as vscode from "vscode"
import { EllmgateAuthProvider } from "../enterprise/auth-provider"
import { AUTH_PROVIDER_ID } from "../enterprise/auth-provider-identity"
import { createSessionVault } from "../enterprise/session-vault"

const EXTENSION_ID = "vindcom.ellmgate"

suite("Ellmgate extension", () => {
  test("activates without throwing in an unconfigured (community/no-config) host", async () => {
    const ext = vscode.extensions.getExtension(EXTENSION_ID)
    assert.ok(ext, `extension ${EXTENSION_ID} is present`)
    await ext.activate()
    assert.strictEqual(ext.isActive, true)
  })

  test("registers the ellmgate commands", async () => {
    const ext = vscode.extensions.getExtension(EXTENSION_ID)
    await ext?.activate()
    const commands = await vscode.commands.getCommands(true)
    assert.ok(commands.includes("ellmgate.openTerminal"), "ellmgate.openTerminal is registered")
    assert.ok(commands.includes("ellmgate.openNewTerminal"), "ellmgate.openNewTerminal is registered")
    assert.ok(commands.includes("ellmgate.addFilepathToTerminal"), "ellmgate.addFilepathToTerminal is registered")
  })

  test("registers Sign In and Sign Out, which work without the chat webview", async () => {
    const ext = vscode.extensions.getExtension(EXTENSION_ID)
    await ext?.activate()
    const commands = await vscode.commands.getCommands(true)
    assert.ok(commands.includes("ellmgate.signIn"), "ellmgate.signIn is registered")
    assert.ok(commands.includes("ellmgate.signOut"), "ellmgate.signOut is registered")
    const manifest = ext?.packageJSON as
      | { contributes?: { commands?: Array<{ command?: string; title?: string }> } }
      | undefined
    const titles = new Map((manifest?.contributes?.commands ?? []).map((entry) => [entry.command, entry.title]))
    assert.strictEqual(titles.get("ellmgate.signIn"), "Ellmgate: Sign In")
    assert.strictEqual(titles.get("ellmgate.signOut"), "Ellmgate: Sign Out")
  })

  test("registers the MCP commands", async () => {
    const ext = vscode.extensions.getExtension(EXTENSION_ID)
    await ext?.activate()
    const commands = await vscode.commands.getCommands(true)
    for (const command of ["ellmgate.mcp.refresh", "ellmgate.mcp.authorize", "ellmgate.mcp.revokeCredential"]) {
      assert.ok(commands.includes(command), `${command} is registered`)
    }
  })

  test("contributes the MCP servers view alongside the chat view", () => {
    const ext = vscode.extensions.getExtension(EXTENSION_ID)
    const manifest = ext?.packageJSON as
      | { contributes?: { views?: Record<string, Array<{ id?: string }>> } }
      | undefined
    const views = manifest?.contributes?.views?.ellmgate ?? []
    assert.ok(
      views.some((view) => view.id === "ellmgate.mcpView"),
      "ellmgate.mcpView is contributed",
    )
  })

  test("refreshes MCP with no engine running, without breaking the extension", async () => {
    const ext = vscode.extensions.getExtension(EXTENSION_ID)
    await ext?.activate()
    await vscode.commands.executeCommand("ellmgate.mcp.refresh")
    assert.strictEqual(ext?.isActive, true, "a failed MCP fetch must not stop someone writing code")
  })

  test("authorises MCP with no engine running, without breaking the extension", async () => {
    const ext = vscode.extensions.getExtension(EXTENSION_ID)
    await ext?.activate()
    await vscode.commands.executeCommand("ellmgate.mcp.authorize", {
      kind: "action",
      id: "action:jira:authorise",
      text: "Authorise in your browser",
      server: "jira",
    })
    assert.strictEqual(ext?.isActive, true, "a broken authorisation path must not stop someone writing code")
  })

  test("keeps the MCP authorise command out of the command palette", () => {
    const ext = vscode.extensions.getExtension(EXTENSION_ID)
    const manifest = ext?.packageJSON as
      | { contributes?: { menus?: { commandPalette?: Array<{ command?: string; when?: string }> } } }
      | undefined
    const entry = manifest?.contributes?.menus?.commandPalette?.find(
      (item) => item.command === "ellmgate.mcp.authorize",
    )
    assert.strictEqual(entry?.when, "false", "Authorise needs a server row, so it is not a palette command")
  })

  test("contributes no admin console URL setting: sign-in settings come from the engine", () => {
    const inspected = vscode.workspace.getConfiguration("ellmgate").inspect("adminConsoleUrl")
    assert.strictEqual(inspected?.defaultValue, undefined, "ellmgate.adminConsoleUrl is not contributed")
  })

  test("registers the Ellmgate authentication provider without a saved session", async () => {
    const config = {
      tenantId: "",
      clientId: "ellmgate-vscode",
      adminConsoleUrl: "https://console.example.test",
      scopes: ["openid"],
      idpType: "local",
    }
    const provider = new EllmgateAuthProvider(config, "development", undefined, createSessionVault())
    try {
      const session = await vscode.authentication.getSession(AUTH_PROVIDER_ID, [], { silent: true })
      assert.strictEqual(session, undefined)
    } finally {
      provider.dispose()
    }
  })
})
