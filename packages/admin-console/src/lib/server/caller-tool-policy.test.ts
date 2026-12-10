import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import z from "zod"
import { PolicyBlock } from "@vindcom/platform-core/schemas/policy-block"
import { PolicySurface } from "@vindcom/platform-core/schemas/policy-surface"
import { GatewayCatalogueApi } from "@vindcom/platform-core/internal-api/gateway-catalogue"
import {
  decideGatewayToolCall,
  gatewayToolPolicy,
  resolveCallerPolicy,
  type CallerPolicySources,
} from "./caller-tool-policy"

const SCHEMAS = join(import.meta.dir, "../../../../platform-core/src/schemas")
const surfaceVectors: unknown = JSON.parse(readFileSync(join(SCHEMAS, "policy-surface.vectors.json"), "utf8"))

const ROLE = "11111111-1111-4111-8111-111111111111"
const OTHER_ROLE = "22222222-2222-4222-8222-222222222222"
const USER = "33333333-3333-4333-8333-333333333333"

type PolicyRow = CallerPolicySources["policies"][number]

function policy(overrides: Partial<PolicyRow>): PolicyRow {
  return {
    enabled: true,
    roleIds: [],
    userIds: [],
    priority: 0,
    rules: [],
    controls: [],
    onBlock: "inherit",
    ...overrides,
  }
}

function sources(policies: PolicyRow[], policyBlock: PolicyBlock.Settings = PolicyBlock.DEFAULTS): CallerPolicySources {
  return { toolPermissions: [], policies, policyBlock }
}

const caller = { roleIds: [ROLE], userId: USER }

describe("resolveCallerPolicy", () => {
  it("delivers each policy's rules and the legacy expansion of its controls with the resolved controls", () => {
    const resolved = resolveCallerPolicy(
      sources([
        policy({
          priority: 1,
          rules: [{ ruleId: "r-fetch", permission: "webfetch", pattern: "*", action: "ask" }],
          controls: [{ id: "block_network", version: 1, params: {} }],
        }),
      ]),
      caller,
    )
    expect(resolved.toolPermissions.map((rule) => rule.permission).sort()).toEqual([
      "capability:network_listen",
      "capability:network_outbound",
      "webfetch",
    ])
    expect(resolved.controls.map((control) => control.id)).toEqual(["block_network"])
    expect(resolved.policyBlock).toEqual(PolicyBlock.DEFAULTS)
  })

  it("leaves out policies that do not apply to the caller", () => {
    const resolved = resolveCallerPolicy(
      sources([
        policy({ roleIds: [OTHER_ROLE], controls: [{ id: "read_only", version: 2, params: {} }] }),
        policy({ enabled: false, controls: [{ id: "block_network", version: 1, params: {} }] }),
      ]),
      caller,
    )
    expect(resolved.controls).toEqual([])
    expect(resolved.toolPermissions).toEqual([])
  })
})

describe("gatewayToolPolicy", () => {
  it("numbers rules by their place in the delivered list and keeps only those that can govern a gateway tool", () => {
    const resolved = resolveCallerPolicy(
      sources([
        policy({
          priority: 1,
          rules: [
            { ruleId: "r-bash", permission: "bash", pattern: "rm *", action: "deny" },
            { ruleId: "r-fetch", permission: "webfetch", pattern: "https://docs/*", action: "allow" },
            {
              ruleId: "r-net",
              permission: "*",
              pattern: "*",
              intent: "network",
              urlPattern: "https://intranet/*",
              action: "deny",
            },
            { ruleId: "r-write", permission: "*", pattern: "*", intent: "write", pathPattern: "*.env", action: "deny" },
          ],
        }),
      ]),
      caller,
    )
    const wire = gatewayToolPolicy(resolved)
    expect(GatewayCatalogueApi.ToolPolicy.safeParse(wire).success).toBe(true)
    const positions = new Map(resolved.toolPermissions.map((rule, index) => [rule.ruleId, index]))
    expect(wire.rules).toEqual([
      {
        ruleId: "r-fetch",
        permission: "webfetch",
        pattern: "https://docs/*",
        action: "allow",
        position: positions.get("r-fetch") ?? -1,
      },
      {
        ruleId: "r-net",
        permission: "capability:network_outbound",
        pattern: "https://intranet/*",
        action: "deny",
        position: positions.get("r-net") ?? -1,
      },
    ])
  })

  it("sends only the controls that apply in every app", () => {
    const resolved = resolveCallerPolicy(
      sources([
        policy({
          controls: [
            { id: "no_shell", version: 1, params: {} },
            { id: "read_only", version: 2, params: { readOnlyTools: ["github_get_issue"] } },
          ],
        }),
      ]),
      caller,
    )
    expect(gatewayToolPolicy(resolved).controls).toEqual([
      { id: "read_only", version: 2, params: { readOnlyTools: ["github_get_issue"] } },
    ])
  })

  it("carries a rule's end the turn choice when policies may override the default", () => {
    const settings = { ...PolicyBlock.DEFAULTS, allowPolicyOverride: true }
    const resolved = resolveCallerPolicy(
      sources(
        [policy({ onBlock: "end_turn", rules: [{ permission: "websearch", pattern: "*", action: "deny" }] })],
        settings,
      ),
      caller,
    )
    expect(gatewayToolPolicy(resolved).rules[0]?.onBlock).toBe("end_turn")
    expect(gatewayToolPolicy(resolved).policyBlock).toEqual(settings)
  })
})

describe("decideGatewayToolCall", () => {
  it("refuses web fetch under No network and allows it under Read-Only", () => {
    const blocked = gatewayToolPolicy(
      resolveCallerPolicy(sources([policy({ controls: [{ id: "block_network", version: 1, params: {} }] })]), caller),
    )
    const readOnly = gatewayToolPolicy(
      resolveCallerPolicy(sources([policy({ controls: [{ id: "read_only", version: 2, params: {} }] })]), caller),
    )
    const tool = { name: "webfetch", kind: "web_fetch" as const }
    expect(decideGatewayToolCall(blocked, tool, "https://a/").action).toBe("deny")
    expect(decideGatewayToolCall(readOnly, tool, "https://a/").action).toBe("allow")
  })
})

const SurfaceVectors = z.object({
  vectors: z.array(z.object({ name: z.string(), input: PolicySurface.Input, expect: PolicySurface.Decision })),
})

describe("the shared surface vectors through the console resolver", () => {
  for (const vector of SurfaceVectors.parse(surfaceVectors).vectors) {
    it(vector.name, () => {
      const { surface, tool, target, controls, rules } = vector.input
      expect(
        decideGatewayToolCall({ rules, controls, policyBlock: PolicyBlock.DEFAULTS }, tool, target, surface),
      ).toEqual(vector.expect)
    })
  }
})
