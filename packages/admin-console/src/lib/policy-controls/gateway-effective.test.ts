import { describe, expect, it } from "bun:test"
import { PolicyCapabilities } from "@vindcom/platform-core/schemas/policy-capabilities"
import type { EffectivePolicy } from "./effective"
import {
  GATEWAY_ACTION_BADGES,
  GATEWAY_ACTION_LABELS,
  GATEWAY_TOOL_ROWS,
  gatewayEffectiveResult,
  type GatewayRow,
} from "./gateway-effective"

const ROLE = "r0000000-0000-4000-8000-000000000001"
const OTHER_ROLE = "r0000000-0000-4000-8000-000000000002"
const USER = "u0000000-0000-4000-8000-000000000001"
const CALLER = { roleIds: [ROLE], userId: USER }

const control = (id: string, params: Record<string, unknown> = {}) => ({ ...PolicyCapabilities.newControl(id), params })

const policy = (overrides: Partial<EffectivePolicy> & { controls?: unknown[] }): EffectivePolicy => ({
  name: "Policy",
  enabled: true,
  roleIds: [],
  userIds: [],
  priority: 0,
  rules: [],
  controls: [],
  onBlock: "inherit",
  ...overrides,
})

function row(rows: readonly GatewayRow[], id: string): GatewayRow {
  const found = rows.find((entry) => entry.id === id)
  if (!found) throw new Error(`no row ${id}`)
  return found
}

function actions(rows: readonly GatewayRow[]): Record<string, string> {
  return Object.fromEntries(rows.map((entry) => [entry.id, entry.action]))
}

describe("gateway effective result", () => {
  it("lists the gateway tools with the tool defaults when no policy applies", () => {
    const rows = gatewayEffectiveResult([], CALLER)
    expect(rows.map((entry) => entry.id)).toEqual(GATEWAY_TOOL_ROWS.map((entry) => entry.id))
    expect(actions(rows)).toEqual({
      web_search: "allow",
      web_fetch: "allow",
      task: "allow",
      mcp_read: "allow",
      mcp_unknown: "ask",
      mcp_change: "ask_every_time",
      plugin: "ask_every_time",
    })
    for (const entry of rows) expect(entry.layer).toEqual({ kind: "default" })
    expect(row(rows, "mcp_unknown").allowForSession).toBe(true)
    expect(row(rows, "mcp_change").allowForSession).toBe(false)
  })

  it("shows No network refusing web search and fetch, naming the control and its policy", () => {
    const rows = gatewayEffectiveResult([policy({ name: "Offline", controls: [control("block_network")] })], CALLER)
    expect(row(rows, "web_search").action).toBe("deny")
    expect(row(rows, "web_fetch").action).toBe("deny")
    expect(row(rows, "web_fetch").layer).toEqual({ kind: "control", control: "No network", policy: "Offline" })
    expect(row(rows, "task").action).toBe("allow")
    expect(row(rows, "mcp_unknown").action).toBe("ask")
  })

  it("shows Maximum restriction refusing the web through its No network member", () => {
    const rows = gatewayEffectiveResult(
      [policy({ name: "Lockdown", controls: [control("maximum_restriction")] })],
      CALLER,
    )
    expect(row(rows, "web_search").action).toBe("deny")
    expect(row(rows, "web_search").layer).toEqual({
      kind: "control",
      control: "Maximum restriction",
      policy: "Lockdown",
    })
  })

  it("shows Read-Only refusing MCP and plugin tools that are not listed, keeping the web and the task helper", () => {
    const rows = gatewayEffectiveResult([policy({ name: "Readers", controls: [control("read_only")] })], CALLER)
    expect(actions(rows)).toEqual({
      web_search: "allow",
      web_fetch: "allow",
      task: "allow",
      mcp_read: "deny",
      mcp_unknown: "deny",
      mcp_change: "deny",
      plugin: "deny",
    })
    expect(row(rows, "mcp_read").layer).toEqual({ kind: "control", control: "Read-Only", policy: "Readers" })
  })

  it("ignores engine-only controls and engine-only custom rules", () => {
    const rows = gatewayEffectiveResult(
      [
        policy({
          controls: [control("no_shell"), control("no_delete"), control("no_code_execution")],
          rules: [
            { permission: "bash", pattern: "*", action: "deny" },
            { permission: "capability:file_delete", pattern: "*", action: "deny" },
            { permission: "*", pattern: "*", intent: "write", pathPattern: "*.env", action: "deny" },
          ],
        }),
      ],
      CALLER,
    )
    expect(actions(rows)).toEqual(actions(gatewayEffectiveResult([], CALLER)))
  })

  it("lets the custom rule latest in the delivered order decide, with its policy and rule id", () => {
    const rows = gatewayEffectiveResult(
      [
        policy({
          name: "Late",
          priority: 10,
          rules: [{ ruleId: "r-allow", permission: "webfetch", pattern: "*", action: "allow" }],
        }),
        policy({
          name: "Early",
          priority: 0,
          rules: [{ ruleId: "r-deny", permission: "webfetch", pattern: "*", action: "deny" }],
        }),
      ],
      CALLER,
    )
    expect(row(rows, "web_fetch").action).toBe("allow")
    expect(row(rows, "web_fetch").layer).toEqual({ kind: "rule", policy: "Late", ruleId: "r-allow" })
    expect(row(rows, "web_search").layer).toEqual({ kind: "default" })
  })

  it("keeps a control's refusal over a custom allow", () => {
    const rows = gatewayEffectiveResult(
      [
        policy({
          name: "Guard",
          controls: [control("block_network")],
          rules: [{ permission: "webfetch", pattern: "*", action: "allow" }],
        }),
      ],
      CALLER,
    )
    expect(row(rows, "web_fetch").action).toBe("deny")
    expect(row(rows, "web_fetch").layer.kind).toBe("control")
  })

  it("applies a network intent rule and a network capability rule to web search and fetch", () => {
    const intent = gatewayEffectiveResult(
      [
        policy({
          name: "Net",
          rules: [{ permission: "*", pattern: "*", intent: "network", urlPattern: "*", action: "ask_every_time" }],
        }),
      ],
      CALLER,
    )
    expect(row(intent, "web_fetch").action).toBe("ask_every_time")
    expect(row(intent, "web_search").action).toBe("ask_every_time")
    expect(row(intent, "web_fetch").layer).toEqual({ kind: "rule", policy: "Net" })
    const capability = gatewayEffectiveResult(
      [policy({ rules: [{ permission: "capability:network_outbound", pattern: "*", action: "deny" }] })],
      CALLER,
    )
    expect(row(capability, "web_search").action).toBe("deny")
  })

  it("shows the result for a call no narrower rule names", () => {
    const rows = gatewayEffectiveResult(
      [
        policy({
          rules: [
            { permission: "webfetch", pattern: "https://docs.example.com/*", action: "deny" },
            { permission: "github_*", pattern: "*", action: "deny" },
          ],
        }),
      ],
      CALLER,
    )
    expect(row(rows, "web_fetch").action).toBe("allow")
    expect(row(rows, "mcp_unknown").action).toBe("ask")
  })

  it("applies a rule for every tool to MCP and plugin tools", () => {
    const rows = gatewayEffectiveResult(
      [policy({ rules: [{ permission: "*", pattern: "*", action: "deny" }] })],
      CALLER,
    )
    for (const entry of rows) expect(entry.action).toBe("deny")
  })

  it("leaves out policies that do not apply to the caller and disabled policies", () => {
    const rows = gatewayEffectiveResult(
      [
        policy({ roleIds: [OTHER_ROLE], controls: [control("block_network")] }),
        policy({ enabled: false, controls: [control("read_only")] }),
      ],
      CALLER,
    )
    expect(actions(rows)).toEqual(actions(gatewayEffectiveResult([], CALLER)))
  })

  it("skips stored rules it cannot read", () => {
    const rows = gatewayEffectiveResult(
      [
        policy({
          rules: [
            { permission: "", pattern: "*", action: "deny" },
            { permission: "webfetch", pattern: "*", action: "block" },
            null,
          ],
        }),
      ],
      CALLER,
    )
    expect(row(rows, "web_fetch").action).toBe("allow")
  })

  it("labels every gateway action with a badge", () => {
    expect(GATEWAY_ACTION_LABELS).toEqual({
      allow: "Allow",
      ask: "Ask",
      ask_every_time: "Ask every time",
      deny: "Deny",
    })
    expect(GATEWAY_ACTION_BADGES.deny).toBe("badge-red")
    expect(GATEWAY_ACTION_BADGES.allow).toBe("badge-green")
  })
})
