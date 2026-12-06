import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { z } from "zod"
import {
  filterPermittedToolIds,
  gatewayToolTarget,
  isGatewayToolAllowedByPolicy,
  isGatewayToolPermitted,
  policyActionForCall,
  policyPermitsCall,
  policyRulesForTool,
  type GatewayToolRule,
} from "./permissions"

describe("gateway agent tool permissions", () => {
  it("allows all tools when permission is empty", () => {
    expect(isGatewayToolPermitted("webfetch", {})).toBe(true)
    expect(isGatewayToolPermitted("websearch", null)).toBe(true)
  })

  it("honors plan persona deny-by-default with explicit allows, since the last matching rule decides", () => {
    const planPermission = {
      "*": "deny",
      grep: "allow",
      webfetch: "allow",
      websearch: "allow",
    } as const

    expect(isGatewayToolPermitted("webfetch", planPermission)).toBe(true)
    expect(isGatewayToolPermitted("websearch", planPermission)).toBe(true)
    expect(isGatewayToolPermitted("task", planPermission)).toBe(false)
  })

  it("offers the tools a persona allows when no blanket deny covers them", () => {
    const allowList = { webfetch: "allow", websearch: "allow", task: "deny" } as const

    expect(isGatewayToolPermitted("webfetch", allowList)).toBe(true)
    expect(isGatewayToolPermitted("websearch", allowList)).toBe(true)
    expect(isGatewayToolPermitted("task", allowList)).toBe(false)
  })

  it("honors build persona allow-by-default with explicit denies", () => {
    const buildPermission = {
      "*": "allow",
      question: "allow",
    } as const

    expect(isGatewayToolPermitted("webfetch", buildPermission)).toBe(true)
    expect(isGatewayToolPermitted("webfetch", buildPermission)).toBe(true)
  })

  it("filters tool ids by permission", () => {
    const ids = ["webfetch", "websearch", "task"] as const
    const filtered = filterPermittedToolIds(ids, {
      task: "deny",
      webfetch: "allow",
      websearch: "allow",
    })
    expect(filtered).toEqual(["webfetch", "websearch"])
    expect(filterPermittedToolIds(ids, { "*": "deny", webfetch: "allow" })).toEqual(["webfetch"])
  })

  it("offers the same tools whatever order the persona map was saved in", () => {
    const generalFirst = { "*": "deny", webfetch: "allow" } as const
    const specificFirst = { webfetch: "allow", "*": "deny" } as const
    for (const permission of [generalFirst, specificFirst]) {
      expect(isGatewayToolPermitted("webfetch", permission)).toBe(true)
      expect(isGatewayToolPermitted("websearch", permission)).toBe(false)
    }
  })

  it("withholds a tool whose exact deny is more specific than a glob allow", () => {
    expect(isGatewayToolPermitted("webfetch", { "web*": "allow", webfetch: "deny" })).toBe(false)
    expect(isGatewayToolPermitted("websearch", { "web*": "allow", webfetch: "deny" })).toBe(true)
  })

  it("allows task for orchestrator-style wildcard allow", () => {
    expect(isGatewayToolPermitted("task", { "*": "allow" })).toBe(true)
  })
})

describe("gateway tool policy enforcement", () => {
  const rule = (permission: string, action: GatewayToolRule["action"], pattern = "*"): GatewayToolRule => ({
    permission,
    pattern,
    action,
  })

  it("offers a tool with no matching policy rule", () => {
    expect(policyActionForCall("task", "explore", [])).toBe("allow")
    expect(isGatewayToolAllowedByPolicy("task", [])).toBe(true)
  })

  it("applies the last matching blanket rule, as the engine does", () => {
    const rules = [rule("*", "deny"), rule("webfetch", "allow")]
    expect(isGatewayToolAllowedByPolicy("webfetch", rules)).toBe(true)
    expect(isGatewayToolAllowedByPolicy("websearch", rules)).toBe(false)
    const shadowed = [rule("webfetch", "allow"), rule("web*", "deny")]
    expect(isGatewayToolAllowedByPolicy("webfetch", shadowed)).toBe(false)
    expect(policyActionForCall("webfetch", "https://a/", shadowed)).toBe("deny")
  })

  it("offers a tool the policy asks about, because the gateway asks the person or fails closed on each call", () => {
    expect(isGatewayToolAllowedByPolicy("webfetch", [rule("webfetch", "ask")])).toBe(true)
    expect(isGatewayToolAllowedByPolicy("webfetch", [rule("webfetch", "ask_allow_session")])).toBe(true)
    expect(policyPermitsCall("webfetch", JSON.stringify({ url: "https://a/" }), [rule("webfetch", "ask")])).toBe(true)
    expect(policyPermitsCall("task", JSON.stringify({ subagent_type: "explore" }), [rule("task", "ask")])).toBe(true)
  })

  it("offers a tool whose policy allows only listed targets, so the gateway decides each call", () => {
    const listed = [rule("webfetch", "deny"), rule("webfetch", "allow", "https://docs.example.com/*")]
    expect(isGatewayToolAllowedByPolicy("webfetch", listed)).toBe(true)
    expect(policyActionForCall("webfetch", "https://docs.example.com/a", listed)).toBe("allow")
    expect(policyActionForCall("webfetch", "https://other.example.com/a", listed)).toBe("deny")
    const asked = [rule("webfetch", "ask"), rule("webfetch", "allow", "https://docs/*")]
    expect(isGatewayToolAllowedByPolicy("webfetch", asked)).toBe(true)
    expect(policyActionForCall("webfetch", "https://elsewhere/", asked)).toBe("ask")
  })

  it("decides a call by the last rule that matches its target, as the engine does on the delivered order", () => {
    const rules = [rule("webfetch", "allow"), rule("webfetch", "deny", "https://evil/*")]
    const evilOnly = [rule("webfetch", "deny", "https://evil/*")]
    expect(isGatewayToolAllowedByPolicy("webfetch", rules)).toBe(true)
    expect(policyActionForCall("webfetch", "https://evil/x", rules)).toBe("deny")
    expect(policyActionForCall("webfetch", "https://good/x", rules)).toBe("allow")
    expect(policyActionForCall("webfetch", "https://evil/x", evilOnly)).toBe("deny")
    expect(policyActionForCall("webfetch", "https://good/x", evilOnly)).toBe("allow")
  })

  it("governs web search by the query and task by the sub-agent name", () => {
    const search = [rule("websearch", "deny"), rule("websearch", "allow", "ellmgate *")]
    expect(policyPermitsCall("websearch", JSON.stringify({ query: "ellmgate docs" }), search)).toBe(true)
    expect(policyPermitsCall("websearch", JSON.stringify({ query: "other" }), search)).toBe(false)
    const task = [rule("task", "deny"), rule("task", "allow", "explore")]
    expect(policyPermitsCall("task", JSON.stringify({ subagent_type: "explore", prompt: "x" }), task)).toBe(true)
    expect(policyPermitsCall("task", JSON.stringify({ subagent_type: "general", prompt: "x" }), task)).toBe(false)
    expect(isGatewayToolAllowedByPolicy("task", task)).toBe(true)
  })

  it("reads the target field the engine reads for each gateway tool", () => {
    expect(gatewayToolTarget("webfetch", JSON.stringify({ url: "https://a/", query: "q" }))).toBe("https://a/")
    expect(gatewayToolTarget("websearch", JSON.stringify({ url: "https://a/", query: "q" }))).toBe("q")
    expect(gatewayToolTarget("task", JSON.stringify({ subagent_type: "explore" }))).toBe("explore")
    expect(gatewayToolTarget("webfetch", JSON.stringify({ url: "https:\\\\a\\b" }))).toBe("https://a/b")
  })

  it("matches the target as the engine does: whole text, a trailing space-star also matches the bare text", () => {
    const search = [rule("websearch", "deny"), rule("websearch", "allow", "ellmgate *")]
    const docs = [rule("webfetch", "deny"), rule("webfetch", "allow", "https://docs/*")]
    expect(policyActionForCall("websearch", "ellmgate", search)).toBe("allow")
    expect(policyActionForCall("webfetch", "https://docs/a\nb", docs)).toBe("allow")
    expect(policyActionForCall("webfetch", "xhttps://docs/a", docs)).toBe("deny")
    expect(policyActionForCall("webfetch", "https://docs", docs)).toBe("deny")
  })

  it("refuses a call whose target is missing, malformed or not text, unless the rules allow it", () => {
    const listed = [rule("webfetch", "deny"), rule("webfetch", "allow", "https://docs/*")]
    for (const raw of ["", "not json", "[]", '{"url":42}', '{"url":null}', "{}"]) {
      expect(policyPermitsCall("webfetch", raw, listed)).toBe(false)
    }
    expect(policyPermitsCall("webfetch", "{}", [rule("webfetch", "allow")])).toBe(true)
  })

  it("withholds a tool the policy denies on every call, including an allow that a later rule covers", () => {
    const withheld: GatewayToolRule[][] = [
      [rule("webfetch", "deny")],
      [rule("webfetch", "allow", "https://ok/*"), rule("webfetch", "deny")],
      [rule("webfetch", "deny"), rule("webfetch", "allow", "https://ok/*"), rule("webfetch", "deny", "https://ok/*")],
      [rule("webfetch", "deny"), rule("webfetch", "ask", "https://ok/*"), rule("webfetch", "deny", "https://ok/*")],
      [rule("webfetch", "ask", "https://ok/*"), rule("webfetch", "deny")],
      [rule("webfetch", "deny"), rule("webfetch", "allow", "https://ok/a?c"), rule("webfetch", "deny", "https://ok/*")],
      [rule("webfetch", "deny"), rule("webfetch", "allow", "git *"), rule("webfetch", "deny", "git*")],
      [rule("webfetch", "deny", "**")],
      [rule("webfetch", "deny", "* *")],
    ]
    for (const rules of withheld) {
      expect(isGatewayToolAllowedByPolicy("webfetch", rules)).toBe(false)
    }
  })

  it("still offers a tool when a later rule covers only part of an allowed target", () => {
    const offered: GatewayToolRule[][] = [
      [
        rule("webfetch", "deny"),
        rule("webfetch", "allow", "https://ok/docs/*"),
        rule("webfetch", "ask", "https://ok/*"),
      ],
      [rule("webfetch", "deny"), rule("webfetch", "ask", "https://ok/*")],
      [rule("webfetch", "deny"), rule("webfetch", "allow", "https://ok/*"), rule("webfetch", "deny", "https://ok/x/*")],
      [rule("webfetch", "deny"), rule("webfetch", "allow", "https://ok/*c"), rule("webfetch", "deny", "https://ok/?c")],
      [rule("webfetch", "deny"), rule("webfetch", "allow", "git *"), rule("webfetch", "deny", "git *x")],
      [rule("webfetch", "deny", "https://evil/*")],
    ]
    for (const rules of offered) {
      expect(isGatewayToolAllowedByPolicy("webfetch", rules)).toBe(true)
    }
  })

  it("hands the gateway only the rules that govern the tool, in delivered order and without intent rules", () => {
    const rules: GatewayToolRule[] = [
      rule("*", "deny"),
      rule("bash", "allow"),
      { ...rule("*", "deny"), intent: "network" },
      rule("web*", "allow", "https://docs/*"),
      rule("webfetch", "deny", "https://docs/private/*"),
    ]
    expect(policyRulesForTool("webfetch", rules)).toEqual([
      { permission: "*", pattern: "*", action: "deny" },
      { permission: "web*", pattern: "https://docs/*", action: "allow" },
      { permission: "webfetch", pattern: "https://docs/private/*", action: "deny" },
    ])
  })

  it("ignores shell intent rules for gateway tools", () => {
    expect(isGatewayToolAllowedByPolicy("webfetch", [{ ...rule("*", "deny"), intent: "network" }])).toBe(true)
    expect(policyActionForCall("webfetch", "https://a/", [{ ...rule("*", "deny"), intent: "network" }])).toBe("allow")
  })

  it("offers a tool a persona asks about, because the gateway asks or fails closed on each call", () => {
    expect(isGatewayToolPermitted("webfetch", { webfetch: "ask" })).toBe(true)
    expect(isGatewayToolPermitted("webfetch", { webfetch: "ask_allow_session" })).toBe(true)
    expect(isGatewayToolPermitted("webfetch", { "*": "allow", webfetch: "ask" })).toBe(true)
    expect(isGatewayToolPermitted("webfetch", { "*": "deny", webfetch: "ask" })).toBe(true)
  })

  it("offers a tool whose persona rules allow some calls, so the gateway decides each call by its arguments", () => {
    expect(isGatewayToolPermitted("webfetch", { "*": "allow", webfetch: { "https://x/*": "deny" } })).toBe(true)
    expect(isGatewayToolPermitted("webfetch", { webfetch: { "*": "ask", "https://docs/*": "allow" } })).toBe(true)
    expect(isGatewayToolPermitted("webfetch", { "*": "deny", webfetch: { "https://docs/*": "allow" } })).toBe(true)
    expect(isGatewayToolPermitted("webfetch", { webfetch: { "*": "deny", "https://docs/*": "allow" } })).toBe(true)
  })

  it("withholds a tool the persona denies on every call, or with an action it does not know", () => {
    expect(isGatewayToolPermitted("webfetch", { webfetch: "sometimes" })).toBe(false)
    expect(isGatewayToolPermitted("webfetch", { "*": "deny" })).toBe(false)
    expect(isGatewayToolPermitted("webfetch", { webfetch: { "*": "deny" } })).toBe(false)
    expect(isGatewayToolPermitted("webfetch", { "web*": "deny" })).toBe(false)
    expect(isGatewayToolPermitted("webfetch", { "*": "allow", webfetch: { "*": "deny" } })).toBe(false)
    expect(isGatewayToolPermitted("webfetch", { "*": "allow", webfetch: "deny" })).toBe(false)
  })

  it("denies a tool a persona denies explicitly even without a wildcard", () => {
    expect(isGatewayToolPermitted("task", { task: "deny" })).toBe(false)
  })
})

const PolicyParityFixture = z.object({
  cases: z.array(
    z.object({
      description: z.string(),
      rules: z.array(
        z.object({
          permission: z.string(),
          pattern: z.string(),
          action: z.enum(["allow", "ask", "ask_allow_session", "deny"]),
        }),
      ),
      tool: z.string(),
      target: z.string(),
      engine: z.enum(["allow", "ask", "ask_allow_session", "deny"]),
    }),
  ),
})

const policyParity = PolicyParityFixture.parse(
  JSON.parse(
    readFileSync(
      new URL("../../../../../engine-config-rs/fixtures/policy-resolution.parity.json", import.meta.url),
      "utf8",
    ),
  ),
)

describe("gateway tool policy parity with the engine on the same delivered list", () => {
  for (const testCase of policyParity.cases) {
    it(testCase.description, () => {
      expect(policyActionForCall(testCase.tool, testCase.target, testCase.rules)).toBe(testCase.engine)
    })
  }
})
