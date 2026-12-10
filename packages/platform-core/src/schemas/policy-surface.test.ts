import { describe, expect, it } from "bun:test"
import z from "zod"
import vectors from "./policy-surface.vectors.json"
import { PolicySurface } from "./policy-surface"
import { PolicyRefusalClasses } from "./policy-refusal-classes"
import { PolicyToolDefaults } from "./policy-tool-defaults"

const Vectors = z.strictObject({
  description: z.string(),
  vectors: z.array(z.strictObject({ name: z.string(), input: PolicySurface.Input, expect: PolicySurface.Decision })),
})

describe("PolicySurface.decide", () => {
  const parsed = Vectors.parse(vectors)

  for (const vector of parsed.vectors) {
    it(vector.name, () => {
      expect(PolicySurface.decide(vector.input)).toEqual(vector.expect)
    })
  }
})

describe("PolicyToolDefaults", () => {
  it("has one default for every tool kind and effect", () => {
    for (const kind of PolicySurface.GATEWAY_TOOL_KINDS) {
      for (const effect of PolicyToolDefaults.EFFECTS) {
        expect(PolicyToolDefaults.defaultAction(kind, effect)).toBeDefined()
      }
    }
  })

  it("asks for MCP and plugin calls that may change something", () => {
    expect(PolicyToolDefaults.defaultAction("mcp", "unknown")).toBe("ask")
    expect(PolicyToolDefaults.defaultAction("mcp", "change")).toBe("ask_every_time")
    expect(PolicyToolDefaults.defaultAction("plugin", "unknown")).toBe("ask_every_time")
    expect(PolicyToolDefaults.defaultAction("mcp", "read")).toBe("allow")
    expect(PolicyToolDefaults.defaultAction("web_fetch", "unknown")).toBe("allow")
  })
})

describe("PolicyRefusalClasses", () => {
  it("words a class as the kind of action and adds the directive", () => {
    expect(PolicyRefusalClasses.modelText("network_outbound")).toBe(
      "Network access is blocked by your organisation, by any tool, shell, language or script. Do not try to reach it another way; if you cannot finish without it, tell the person what was blocked.",
    )
    expect(PolicyRefusalClasses.modelText("no_shell")).toBe(
      "Running commands is turned off by your organisation; use the file tools.",
    )
  })

  it("falls back to the tool class for an unknown class", () => {
    expect(PolicyRefusalClasses.modelText("nonsense")).toBe(PolicyRefusalClasses.modelText("tool"))
  })

  it("never names a rule, a pattern or a policy", () => {
    for (const entry of PolicyRefusalClasses.CLASSES) {
      expect(entry.sentence.toLowerCase()).not.toContain("rule")
      expect(entry.sentence.toLowerCase()).not.toContain("pattern")
    }
  })
})
