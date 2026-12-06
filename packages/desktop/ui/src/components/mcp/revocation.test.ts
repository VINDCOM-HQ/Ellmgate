import { describe, expect, test } from "bun:test"
import { dict as en } from "@/i18n/en"
import { parseMcpInventory } from "./inventory"
import {
  MCP_REVOCATION_CODES,
  MCP_REVOCATION_UNKNOWN_KEY,
  mcpIsRevocable,
  mcpRevocationMessageKey,
  mcpRevocationView,
  readMcpRevocationCode,
  retainedMcpRevocations,
  type McpRevocationMessageKey,
  type McpRevocationOutcome,
} from "./revocation"

function inventory() {
  return parseMcpInventory({
    generation: 1,
    policyVersion: "mcp-grant-v1",
    governanceMode: "enforce",
    stale: false,
    servers: [
      { serverName: "jira", status: "connected", toolCount: 2, gateRequirement: "none" },
      { serverName: "github", status: "disabled", toolCount: 1 },
      { serverName: "confluence", status: "needs_authorization", toolCount: 0 },
    ],
    tools: [],
    serversPendingAuthorization: [
      { serverName: "confluence", credentialMode: "per_user_oauth", reason: "user_authorization_required" },
    ],
  })
}

describe("mcp revocation refusal taxonomy", () => {
  test("the engine's ten revocation codes are the ones this surface knows", () => {
    expect([...MCP_REVOCATION_CODES]).toEqual([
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
    ])
  })

  test("every code carries its own key and its own English sentence", () => {
    const keys = MCP_REVOCATION_CODES.map((code) => mcpRevocationMessageKey(code))
    expect(new Set(keys).size).toBe(MCP_REVOCATION_CODES.length)

    const messages = keys.map((key) => en[key])
    for (const message of messages) {
      expect(typeof message).toBe("string")
      expect(message.length).toBeGreaterThan(0)
    }
    expect(new Set(messages).size).toBe(MCP_REVOCATION_CODES.length)
  })

  test("a code this version does not know falls back to its own sentence", () => {
    expect(readMcpRevocationCode("mcp_revocation_teapot")).toBeUndefined()
    expect(readMcpRevocationCode(undefined)).toBeUndefined()
    expect(readMcpRevocationCode(" mcp_revocation_denied ")).toBe("mcp_revocation_denied")
    expect(mcpRevocationMessageKey(undefined)).toBe(MCP_REVOCATION_UNKNOWN_KEY)
    expect(typeof en[MCP_REVOCATION_UNKNOWN_KEY]).toBe("string")
  })

  test("no refusal sends a standard user to the admin console", () => {
    const keys: McpRevocationMessageKey[] = [
      ...MCP_REVOCATION_CODES.map(mcpRevocationMessageKey),
      MCP_REVOCATION_UNKNOWN_KEY,
    ]
    for (const key of keys) {
      expect(en[key].toLowerCase()).not.toContain("console")
    }
  })
})

describe("showing what the engine revoked", () => {
  test("nothing stored is honest, not a claimed revocation", () => {
    const nothing = mcpRevocationView({ kind: "revoked", serverName: "jira", nothingStored: true }, false)
    const something = mcpRevocationView({ kind: "revoked", serverName: "jira", nothingStored: false }, false)
    expect(nothing.status?.messageKey).toBe("mcpPanel.revoke.nothingStored")
    expect(something.status?.messageKey).toBe("mcpPanel.revoke.done")
    expect(nothing.status?.messageKey).not.toBe(something.status?.messageKey)
    expect(en["mcpPanel.revoke.nothingStored"].toLowerCase()).not.toContain("deleted")
    expect(en["mcpPanel.revoke.done"].toLowerCase()).toContain("every")
  })
})

describe("what the surface offers", () => {
  test("only a server that could hold a credential is offered revocation", () => {
    expect(mcpIsRevocable("ready")).toBe(true)
    expect(mcpIsRevocable("withheld")).toBe(true)
    expect(mcpIsRevocable("unavailable")).toBe(true)
    expect(mcpIsRevocable("needs_auth")).toBe(false)
    expect(mcpIsRevocable("stale")).toBe(false)
    expect(mcpIsRevocable("unreachable")).toBe(false)
  })

  test("the action label and the working line come from the dictionary", () => {
    const idle = mcpRevocationView(undefined, false)
    expect(idle.actionKey).toBe("mcpPanel.revoke.action")
    expect(idle.status).toBeUndefined()

    const busy = mcpRevocationView(undefined, true)
    expect(busy.status?.kind).toBe("working")
    expect(typeof en[busy.status?.messageKey ?? "mcpPanel.revoke.action"]).toBe("string")
  })

  test("an outcome is dropped once its server can no longer hold a credential", () => {
    const outcomes: Record<string, McpRevocationOutcome> = {
      jira: { kind: "revoked", serverName: "jira", nothingStored: false },
      confluence: { kind: "revoked", serverName: "confluence", nothingStored: false },
      gone: { kind: "revoked", serverName: "gone", nothingStored: false },
    }
    expect(Object.keys(retainedMcpRevocations(outcomes, inventory()))).toEqual(["jira"])
  })
})

describe("withholding and revoking are two different things", () => {
  test("their copy describes two different blast radii", () => {
    const withhold = [en["mcpPanel.hint.ready"], en["mcpPanel.hint.withheld"]].join(" ").toLowerCase()
    const revoke = [
      en["mcpPanel.revoke.title"],
      en["mcpPanel.revoke.description"],
      en["mcpPanel.revoke.confirm"],
      en["mcpPanel.revoke.done"],
    ]
      .join(" ")
      .toLowerCase()

    expect(withhold).toContain("this device")
    expect(withhold).not.toContain("revoke")
    expect(withhold).not.toContain("credential")

    expect(revoke).toContain("revoke")
    expect(revoke).toContain("every client")
    expect(revoke).toContain("sign in again")
    expect(revoke).not.toContain("this device only")
  })

  test("the confirmation names the thing it is not, so the two cannot be confused", () => {
    expect(en["mcpPanel.revoke.confirm"].toLowerCase()).toContain("withhold")
    expect(en["mcpPanel.revoke.confirm.action"].toLowerCase()).toContain("revoke")
    expect(en["mcpPanel.revoke.confirm.cancel"].toLowerCase()).not.toContain("revoke")
  })

  test("the two actions have different labels and neither borrows the other's word", () => {
    const labels = [en["mcpPanel.revoke.action"], en["mcpPanel.state.withheld"], en["mcpPanel.hint.ready"]]
    expect(new Set(labels).size).toBe(labels.length)
    expect(en["mcpPanel.revoke.action"].toLowerCase()).not.toContain("withhold")
    expect(en["mcpPanel.revoke.action"].toLowerCase()).not.toContain("disconnect")
  })
})

describe("the shared revocation contract", () => {
  test("this surface names every refusal the engine can emit", async () => {
    const contractPath = new URL("../../../../../sdk/contract/mcp-revocation-codes.contract.json", import.meta.url)
    const contract = (await Bun.file(contractPath).json()) as { codes: Array<{ code: string }> }
    const published = contract.codes.map((entry) => entry.code).sort()
    const surfaced: readonly string[] = MCP_REVOCATION_CODES

    expect(published.length).toBeGreaterThan(0)
    expect([...surfaced].sort()).toEqual(published)

    for (const code of MCP_REVOCATION_CODES) {
      const key = mcpRevocationMessageKey(code)
      expect(key).not.toBe(MCP_REVOCATION_UNKNOWN_KEY)
      expect(en[key]).toBeString()
    }
  })
})
