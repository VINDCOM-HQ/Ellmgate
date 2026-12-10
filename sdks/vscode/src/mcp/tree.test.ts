import { describe, it, expect, beforeEach, mock } from "bun:test"
import type { McpInventory } from "./inventory"
import { parseInventory, unreachableInventory } from "./inventory"
import type { McpAuthorisationOutcome } from "./authorisation"
import { engineUnreachable, readLaunchGrant, readRefusal } from "./authorisation"
import type { McpRevocationOutcome } from "./revocation"
import { readRevocation, readRevocationRefusal, revocationConfirmation } from "./revocation"
import type { McpNode } from "./tree-model"

const LAUNCH_TOKEN = "b0YIVc4nUeGtQlKZ2fWq9sXpAoRmT7yD1jHgNvEz3Lk"
const LAUNCH_URL = `https://gateway.example.com/mcp/oauth/launch/0a4b1c2d-3e4f-4a5b-8c9d-0e1f2a3b4c5d?lt=${LAUNCH_TOKEN}`

const ENGINE_CODES = [
  "mcp_policy_stale",
  "mcp_server_unknown",
  "mcp_server_not_pending",
  "mcp_gateway_unreachable",
  "mcp_gateway_unauthenticated",
  "mcp_authorization_unconfigured",
  "mcp_authorization_denied",
  "mcp_authorization_rate_limited",
  "mcp_authorization_provider_unavailable",
  "mcp_authorization_unavailable",
  "mcp_authorization_rejected",
  "mcp_authorization_unusable",
  "mcp_authorization_expired",
] as const

interface Recorder {
  opened: string[]
  warnings: string[]
  information: string[]
  modals: string[]
  commands: Map<string, (argument?: unknown) => unknown>
  answerModal: (message: string, choices: string[]) => string | undefined
}

const recorder: Recorder = {
  opened: [],
  warnings: [],
  information: [],
  modals: [],
  commands: new Map(),
  answerModal: () => undefined,
}

class StubEventEmitter {
  fire(): void {}
  dispose(): void {}
  get event() {
    return () => ({ dispose: () => undefined })
  }
}

class StubTreeItem {
  id: string | undefined
  description: string | undefined
  iconPath: unknown
  contextValue: string | undefined
  tooltip: unknown
  command: unknown
  accessibilityInformation: unknown
  constructor(
    public label: string,
    public collapsibleState: number,
  ) {}
}

class StubMarkdownString {
  value = ""
  appendMarkdown(text: string): this {
    this.value += text
    return this
  }
}

mock.module("vscode", () => ({
  EventEmitter: StubEventEmitter,
  TreeItem: StubTreeItem,
  MarkdownString: StubMarkdownString,
  ThemeIcon: class {
    constructor(
      public id: string,
      public color?: unknown,
    ) {}
  },
  ThemeColor: class {
    constructor(public id: string) {}
  },
  TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
  StatusBarAlignment: { Left: 1, Right: 2 },
  ViewColumn: { Active: -1, Beside: -2 },
  ProgressLocation: { Notification: 15 },
  ExtensionMode: { Production: 1, Development: 2, Test: 3 },
  FileType: { File: 1, Directory: 2 },
  authentication: {},
  workspace: {},
  Uri: { parse: (value: string) => ({ toString: () => value, value }) },
  env: {
    openExternal: (uri: { value: string }) => {
      recorder.opened.push(uri.value)
      return Promise.resolve(true)
    },
  },
  window: {
    createTreeView: () => ({
      description: "",
      badge: undefined,
      onDidChangeVisibility: () => ({ dispose: () => undefined }),
      dispose: () => undefined,
    }),
    showWarningMessage: (message: string, ...rest: unknown[]) => {
      const options = rest[0]
      const modal = typeof options === "object" && options !== null && "modal" in options
      if (!modal) {
        recorder.warnings.push(message)
        return Promise.resolve(undefined)
      }
      const choices = rest.slice(1).filter((choice): choice is string => typeof choice === "string")
      recorder.modals.push(message)
      return Promise.resolve(recorder.answerModal(message, choices))
    },
    showInformationMessage: (message: string) => {
      recorder.information.push(message)
      return Promise.resolve(undefined)
    },
  },
  commands: {
    registerCommand: (name: string, handler: (argument?: unknown) => unknown) => {
      recorder.commands.set(name, handler)
      return { dispose: () => undefined }
    },
  },
}))

const { McpTreeProvider } = await import("./tree")

function wire(servers: Record<string, Record<string, unknown>>): Record<string, unknown>[] {
  return Object.entries(servers).map(([serverName, entry]) => ({ serverName, ...entry }))
}

function pendingInventory(): McpInventory {
  return parseInventory({
    generation: 1,
    policyVersion: "mcp-grant-v1",
    governanceMode: "enforce",
    maxAgeSeconds: 300,
    ageMs: 10,
    stale: false,
    servers: wire({ jira: { status: "needs_authorization", toolCount: 0 } }),
    tools: [],
    serversPendingAuthorization: [
      { serverName: "jira", credentialMode: "per_user_oauth", reason: "user_authorization_required" },
    ],
  })
}

function grant(): McpAuthorisationOutcome {
  return readLaunchGrant(
    { serverName: "jira", launchUrl: LAUNCH_URL, expiresAt: new Date(Date.now() + 600_000).toISOString() },
    "jira",
    Date.now(),
  )
}

interface Harness {
  provider: InstanceType<typeof McpTreeProvider>
  fetches: () => number
  authorisations: string[]
  revocations: string[]
  authorise: (node?: McpNode) => Promise<void>
  revoke: (node?: McpNode) => Promise<void>
  dispose: () => void
}

function harness(
  outcome: McpAuthorisationOutcome | (() => McpAuthorisationOutcome),
  inventory: () => McpInventory = pendingInventory,
  revocation: McpRevocationOutcome | (() => McpRevocationOutcome) = readRevocation(204, "jira"),
): Harness {
  let fetches = 0
  const authorisations: string[] = []
  const revocations: string[] = []
  const provider = new McpTreeProvider({
    fetchInventory: async () => {
      fetches += 1
      return inventory()
    },
    beginAuthorisation: async (name: string) => {
      authorisations.push(name)
      return typeof outcome === "function" ? outcome() : outcome
    },
    revokeCredential: async (name: string) => {
      revocations.push(name)
      return typeof revocation === "function" ? revocation() : revocation
    },
  })
  const disposables = provider.register()
  const handler = recorder.commands.get("ellmgate.mcp.authorize")
  if (!handler) throw new Error("ellmgate.mcp.authorize was not registered")
  const revokeHandler = recorder.commands.get("ellmgate.mcp.revokeCredential")
  if (!revokeHandler) throw new Error("ellmgate.mcp.revokeCredential was not registered")
  return {
    provider,
    fetches: () => fetches,
    authorisations,
    revocations,
    authorise: async (node?: McpNode) => {
      await handler(node)
    },
    revoke: async (node?: McpNode) => {
      await revokeHandler(node)
    },
    dispose: () => {
      for (const disposable of disposables) disposable.dispose()
      provider.dispose()
    },
  }
}

function readyInventory(): McpInventory {
  return parseInventory({
    generation: 1,
    policyVersion: "mcp-grant-v1",
    governanceMode: "enforce",
    maxAgeSeconds: 300,
    ageMs: 10,
    stale: false,
    servers: wire({ jira: { status: "connected", toolCount: 2, gateRequirement: "none" } }),
    tools: [],
    serversPendingAuthorization: [],
  })
}

function readyServerNode(): McpNode {
  return {
    kind: "server",
    id: "server:jira",
    name: "jira",
    state: "ready",
    measure: "2 tools",
    expandable: true,
    defaultExpanded: false,
  }
}

function actionNode(server = "jira"): McpNode {
  return { kind: "action", id: `action:${server}:authorise`, text: "Authorise", server }
}

function renderedText(provider: InstanceType<typeof McpTreeProvider>): string {
  const parts: string[] = [JSON.stringify(provider)]
  for (const node of provider.getChildren()) {
    parts.push(JSON.stringify(node))
    parts.push(JSON.stringify(provider.getTreeItem(node)))
    for (const child of provider.getChildren(node)) {
      parts.push(JSON.stringify(child))
      parts.push(JSON.stringify(provider.getTreeItem(child)))
    }
  }
  return parts.join(" ")
}

beforeEach(() => {
  recorder.opened.splice(0)
  recorder.warnings.splice(0)
  recorder.information.splice(0)
  recorder.modals.splice(0)
  recorder.answerModal = (_message, choices) => choices[0]
})

describe("Authorise on a pending server", () => {
  it("opens the launch url the engine minted, and nothing else", async () => {
    const test = harness(grant())
    await test.authorise(actionNode())
    expect(test.authorisations).toEqual(["jira"])
    expect(recorder.opened).toEqual([LAUNCH_URL])
    test.dispose()
  })

  it("tells the developer the link works once and when it expires", async () => {
    const test = harness(grant())
    await test.authorise(actionNode())
    expect(recorder.information).toHaveLength(1)
    expect(recorder.information[0].toLowerCase()).toContain("once")
    expect(recorder.information[0]).toContain("10 minutes")
    expect(recorder.warnings).toEqual([])
    test.dispose()
  })

  it("works from the server row as well as the action row", async () => {
    const test = harness(grant())
    await test.authorise({
      kind: "server",
      id: "server:jira",
      name: "jira",
      state: "needsAuth",
      measure: "no tools",
      expandable: true,
      defaultExpanded: true,
    })
    expect(recorder.opened).toEqual([LAUNCH_URL])
    test.dispose()
  })

  it("does nothing at all when no server row is in hand", async () => {
    const test = harness(grant())
    await test.authorise(undefined)
    expect(test.authorisations).toEqual([])
    expect(recorder.opened).toEqual([])
    test.dispose()
  })

  it("does not re-check the inventory immediately, because the browser leg takes time", async () => {
    const test = harness(grant())
    await test.authorise(actionNode())
    expect(test.fetches()).toBe(0)
    test.dispose()
  })
})

describe("Authorise refusals", () => {
  for (const code of ENGINE_CODES) {
    it(`shows the message for ${code} rather than a generic failure or a console link`, async () => {
      const refusal = readRefusal(409, { error: { code, message: "engine text", status: 409 } })
      if (refusal.ok) throw new Error("expected a refusal")
      const test = harness(refusal)
      await test.authorise(actionNode())
      expect(recorder.opened).toEqual([])
      expect(recorder.warnings).toHaveLength(1)
      expect(recorder.warnings[0]).toContain(refusal.refusal.message)
      expect(recorder.warnings[0].toLowerCase()).not.toContain("admin console")
      test.dispose()
    })
  }

  it("gives every refusal class its own wording", async () => {
    const seen = new Set<string>()
    for (const code of ENGINE_CODES) {
      recorder.warnings.splice(0)
      const refusal = readRefusal(409, { error: { code, message: "engine text", status: 409 } })
      const test = harness(refusal)
      await test.authorise(actionNode())
      seen.add(recorder.warnings[0])
      test.dispose()
    }
    expect(seen.size).toBe(ENGINE_CODES.length)
  })

  it("refuses a malformed launch url rather than opening it", async () => {
    const test = harness(
      readLaunchGrant(
        {
          serverName: "jira",
          launchUrl: "javascript:alert(1)",
          expiresAt: Date.now() + 60_000,
        },
        "jira",
        Date.now(),
      ),
    )
    await test.authorise(actionNode())
    expect(recorder.opened).toEqual([])
    expect(recorder.warnings).toHaveLength(1)
    test.dispose()
  })

  it("refuses an expired launch url rather than opening it", async () => {
    const test = harness(
      readLaunchGrant({ serverName: "jira", launchUrl: LAUNCH_URL, expiresAt: Date.now() - 1_000 }, "jira", Date.now()),
    )
    await test.authorise(actionNode())
    expect(recorder.opened).toEqual([])
    expect(recorder.warnings[0]).not.toContain(LAUNCH_TOKEN)
    test.dispose()
  })

  it("re-checks the inventory once on a refusal, so a row that is no longer pending corrects itself", async () => {
    const test = harness(
      readRefusal(409, { error: { code: "mcp_server_not_pending", message: "engine text", status: 409 } }),
    )
    await test.authorise(actionNode())
    expect(test.fetches()).toBe(1)
    test.dispose()
  })

  it("says the engine is the problem when the engine is not answering", async () => {
    const test = harness(engineUnreachable(), unreachableInventory)
    await test.authorise(actionNode())
    expect(recorder.opened).toEqual([])
    expect(recorder.warnings[0].toLowerCase()).toContain("unaffected")
    test.dispose()
  })
})

describe("what a pending row promises before it is pressed", () => {
  it("tells the reader the link is browser-based, single use and short lived", async () => {
    const test = harness(grant())
    await test.provider.refresh()
    const server = test.provider.getChildren().find((node) => node.kind === "server")
    if (!server) throw new Error("expected a server row")
    const tooltip = JSON.stringify(test.provider.getTreeItem(server)).toLowerCase()
    expect(tooltip).toContain("browser")
    expect(tooltip).toContain("once")
    expect(tooltip).toContain("ten minutes")
    expect(tooltip).not.toContain("admin console")
    test.dispose()
  })
})

describe("the launch url is retained nowhere", () => {
  it("appears in no tree node, tree item or provider field after Authorise", async () => {
    const test = harness(grant())
    await test.provider.refresh()
    await test.authorise(actionNode())
    const rendered = renderedText(test.provider)
    expect(rendered).not.toContain(LAUNCH_TOKEN)
    expect(rendered).not.toContain("gateway.example.com")
    test.dispose()
  })

  it("is absent from the tree even after a refresh that follows the launch", async () => {
    const test = harness(grant())
    await test.authorise(actionNode())
    await test.provider.refresh()
    expect(renderedText(test.provider)).not.toContain(LAUNCH_TOKEN)
    test.dispose()
  })
})

describe("a dead engine never stops someone writing code", () => {
  it("still renders the tree and still refuses authorisation cleanly", async () => {
    const test = harness(engineUnreachable(), () => {
      throw new Error("engine is not running")
    })
    await test.provider.refresh()
    const nodes = test.provider.getChildren()
    expect(nodes.some((node) => node.kind === "banner")).toBe(true)
    await test.authorise(actionNode())
    expect(recorder.warnings).toHaveLength(1)
    expect(recorder.opened).toEqual([])
    test.dispose()
  })
})

describe("Revoking a stored sign-in", () => {
  it("confirms first, and revokes nothing when the developer declines", async () => {
    recorder.answerModal = () => undefined
    const test = harness(grant(), readyInventory)
    await test.revoke(readyServerNode())
    expect(recorder.modals).toHaveLength(1)
    expect(test.revocations).toEqual([])
    expect(test.fetches()).toBe(0)
    test.dispose()
  })

  it("the confirmation says the blast radius", async () => {
    recorder.answerModal = () => undefined
    const test = harness(grant(), readyInventory)
    await test.revoke(readyServerNode())
    const prompt = recorder.modals[0]!.toLowerCase()
    expect(prompt).toContain("every client")
    expect(prompt).toContain("sign in again")
    expect(recorder.modals[0]).toBe(revocationConfirmation("jira").message)
    test.dispose()
  })

  it("revokes on confirmation, says what happened and re-checks the inventory", async () => {
    const test = harness(grant(), readyInventory)
    await test.revoke(readyServerNode())
    expect(test.revocations).toEqual(["jira"])
    expect(recorder.information).toHaveLength(1)
    expect(recorder.information[0]!.toLowerCase()).toContain("deleted")
    expect(recorder.information[0]!.toLowerCase()).toContain("every client")
    expect(test.fetches()).toBe(1)
    test.dispose()
  })

  it("a server with no stored credential is reported honestly rather than as a revocation", async () => {
    const test = harness(grant(), readyInventory, readRevocationRefusal(404, {}, "jira", "mcp_credential_not_found"))
    await test.revoke(readyServerNode())
    expect(recorder.information).toHaveLength(1)
    expect(recorder.information[0]!.toLowerCase()).toContain("nothing was revoked")
    expect(recorder.information[0]!.toLowerCase()).not.toContain("deleted")
    expect(recorder.warnings).toEqual([])
    test.dispose()
  })

  it("renders its own words on every refusal, never the engine's or the gateway's", async () => {
    const seen = new Set<string>()
    for (const code of [
      "mcp_policy_stale",
      "mcp_server_unknown",
      "mcp_server_unidentified",
      "mcp_gateway_unreachable",
      "mcp_gateway_unauthenticated",
      "mcp_revocation_denied",
      "mcp_revocation_rate_limited",
      "mcp_revocation_unavailable",
      "mcp_revocation_rejected",
      "mcp_revocation_unusable",
    ]) {
      recorder.warnings.splice(0)
      recorder.information.splice(0)
      const refusal = readRevocationRefusal(409, { error: { code, message: "engine prose", status: 409 } }, "jira")
      const test = harness(grant(), readyInventory, refusal)
      await test.revoke(readyServerNode())
      expect(recorder.warnings).toHaveLength(1)
      expect(recorder.warnings[0]).not.toContain("engine prose")
      expect(recorder.warnings[0]!.toLowerCase()).not.toContain("admin console")
      expect(recorder.information).toEqual([])
      seen.add(recorder.warnings[0]!)
      test.dispose()
    }
    expect(seen.size).toBe(10)
  })

  it("does nothing at all when no server row is in hand", async () => {
    const test = harness(grant(), readyInventory)
    await test.revoke(undefined)
    expect(recorder.modals).toEqual([])
    expect(test.revocations).toEqual([])
    test.dispose()
  })
})

describe("the MCP row and its commands", () => {
  it("explains what revoking does without offering a withhold command", async () => {
    const test = harness(grant(), readyInventory)
    await test.provider.refresh()
    const server = test.provider.getChildren().find((node) => node.kind === "server")
    if (!server) throw new Error("the ready server must be listed")
    const tooltip = JSON.stringify(test.provider.getTreeItem(server)).toLowerCase()
    expect(tooltip).toContain("revoke sign-in deletes the credential")
    expect(tooltip).toContain("every client you use loses access")
    expect(tooltip).not.toContain("withhold")
    test.dispose()
  })

  it("registers authorise, refresh and revoke and no connect or disconnect command", () => {
    const test = harness(grant(), readyInventory)
    expect(recorder.commands.has("ellmgate.mcp.revokeCredential")).toBe(true)
    expect(recorder.commands.has("ellmgate.mcp.authorize")).toBe(true)
    expect(recorder.commands.has("ellmgate.mcp.withhold")).toBe(false)
    expect(recorder.commands.has("ellmgate.mcp.offer")).toBe(false)
    test.dispose()
  })
})
