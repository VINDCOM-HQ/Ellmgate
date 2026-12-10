import { describe, expect, it } from "bun:test"
import type { AdvisorConfig } from "@vindcom/platform-core/schemas/advisor-config"
import { applyRoleOverrides, hasCallerScope } from "./advisor-role-overrides"

const BASE: AdvisorConfig.Managed = {
  enabled: true,
  sensitivity: "strict",
  checkCategories: ["security_risks", "destructive_ops"],
  safeCommandCategories: [],
  model: null,
  maxTokens: 200,
  highRiskTools: ["deploy_prod"],
}

describe("applyRoleOverrides", () => {
  it("keeps the tenant config when no role carries an override", () => {
    expect(applyRoleOverrides(BASE, [{ use_agent: true }, null])).toEqual(BASE)
  })

  it("applies the most permissive sensitivity and combines categories across roles", () => {
    const merged = applyRoleOverrides(BASE, [
      { advisorPolicy: { sensitivity: "balanced", additionalSafeCategories: ["dev_tools"] } },
      { advisorPolicy: { sensitivity: "permissive", disabledCheckCategories: ["destructive_ops"] } },
    ])
    expect(merged.sensitivity).toBe("permissive")
    expect(merged.safeCommandCategories).toEqual(["dev_tools"])
    expect(merged.checkCategories).toEqual(["security_risks"])
    expect(merged.highRiskTools).toEqual(["deploy_prod"])
  })

  it("never makes the review stricter than the tenant setting", () => {
    expect(
      applyRoleOverrides({ ...BASE, sensitivity: "balanced" }, [{ advisorPolicy: { sensitivity: "strict" } }])
        .sensitivity,
    ).toBe("balanced")
  })

  it("ignores a malformed override", () => {
    expect(applyRoleOverrides(BASE, [{ advisorPolicy: { sensitivity: "off" } }])).toEqual(BASE)
  })
})

describe("hasCallerScope", () => {
  it("is true only when the gateway named a caller", () => {
    expect(hasCallerScope(new Headers())).toBe(false)
    expect(hasCallerScope(new Headers({ "x-user-subject": "u" }))).toBe(true)
    expect(hasCallerScope(new Headers({ "x-ellmgate-acting-role-ids": "r" }))).toBe(true)
  })
})
