import { describe, expect, it } from "bun:test"
import { AdvisorConfig } from "./advisor-config"

describe("AdvisorConfig.HighRiskTools", () => {
  it("trims names and removes case-insensitive duplicates keeping the first spelling", () => {
    expect(AdvisorConfig.HighRiskTools.parse([" Deploy_Prod", "deploy_prod", "DEPLOY_PROD ", "drop.db"])).toEqual([
      "Deploy_Prod",
      "drop.db",
    ])
  })

  it("accepts MCP style names", () => {
    expect(AdvisorConfig.HighRiskTools.parse(["mcp:infra.drop-db", "server__tool"])).toEqual([
      "mcp:infra.drop-db",
      "server__tool",
    ])
  })

  it.each(["", "   ", "rm -rf", "../x", "a/b", "tool\u0000x", "tool\r\nx", "-leading", "x".repeat(129)])(
    "rejects %p",
    (name) => {
      expect(AdvisorConfig.HighRiskTools.safeParse([name]).success).toBe(false)
    },
  )

  it("rejects more than 50 distinct names", () => {
    const names = Array.from({ length: 51 }, (_, i) => `t${i}`)
    expect(AdvisorConfig.HighRiskTools.safeParse(names).success).toBe(false)
  })

  it("applies the limit after de-duplication", () => {
    const names = [...Array.from({ length: 50 }, (_, i) => `t${i}`), "T0", "T1"]
    expect(AdvisorConfig.HighRiskTools.parse(names)).toHaveLength(50)
  })

  it("rejects non-array input", () => {
    expect(AdvisorConfig.HighRiskTools.safeParse("bash").success).toBe(false)
  })
})

describe("AdvisorConfig.parseStoredHighRiskTools", () => {
  it("returns the validated list", () => {
    expect(AdvisorConfig.parseStoredHighRiskTools(["a", "A", "b"])).toEqual(["a", "b"])
  })

  it.each([null, undefined])("treats %p as empty", (value) => {
    expect(AdvisorConfig.parseStoredHighRiskTools(value)).toEqual([])
  })

  it("drops a corrupt list entirely", () => {
    expect(AdvisorConfig.parseStoredHighRiskTools(["ok", "not ok"])).toEqual([])
  })
})

describe("AdvisorConfig update and managed shapes", () => {
  it("accepts highRiskTools on update", () => {
    expect(AdvisorConfig.Update.parse({ highRiskTools: ["x", "X"] }).highRiskTools).toEqual(["x"])
  })

  it("defaults managed highRiskTools to empty", () => {
    expect(AdvisorConfig.Managed.parse({}).highRiskTools).toEqual([])
  })

  it("keeps the client default list in sync with the gateway defaults", () => {
    expect([...AdvisorConfig.DEFAULT_HIGH_RISK_TOOLS]).toEqual([
      "bash",
      "shell",
      "run_command",
      "write",
      "edit",
      "multiedit",
      "apply_patch",
      "delete",
      "office_write",
    ])
  })
})

describe("AdvisorConfig advisor model", () => {
  it("counts a provider and model reference as a configured advisor model", () => {
    expect(AdvisorConfig.hasAdvisorModel("anthropic/claude-haiku")).toBe(true)
    expect(AdvisorConfig.hasAdvisorModel("openai:gpt-test")).toBe(true)
    expect(AdvisorConfig.hasAdvisorModel(" openai:gpt-test ")).toBe(true)
  })

  it("counts a blank or unreadable reference as no advisor model, as the gateway does", () => {
    for (const model of [null, undefined, "", "   ", "plain", "/model", "provider/", ":model"]) {
      expect(AdvisorConfig.hasAdvisorModel(model)).toBe(false)
    }
  })

  it("reports the Advisor inactive only when it is on and has no advisor model", () => {
    expect(AdvisorConfig.inactiveWithoutModel({ enabled: true, model: null })).toBe(true)
    expect(AdvisorConfig.inactiveWithoutModel({ enabled: true, model: "" })).toBe(true)
    expect(AdvisorConfig.inactiveWithoutModel({ enabled: true, model: "openai:gpt-test" })).toBe(false)
    expect(AdvisorConfig.inactiveWithoutModel({ enabled: false, model: null })).toBe(false)
  })
})
