import { describe, expect, it } from "bun:test"
import {
  GATEWAY_ADMIN_GOVERNANCE_BLOCKED_CONTROLS,
  GATEWAY_ADMIN_GOVERNANCE_COPY,
  assertGatewayAdminGovernancePayloadNoLeak,
} from "./gateway-admin-governance"

describe("gateway-admin-governance honesty", () => {
  it("documents enforced budget and MCP allowlist editors and blocked cache controls", () => {
    expect(GATEWAY_ADMIN_GOVERNANCE_COPY.requestCountBudgets).toContain("before provider dispatch")
    expect(GATEWAY_ADMIN_GOVERNANCE_COPY.requestCountBudgets).toContain("reserving budget")
    expect(GATEWAY_ADMIN_GOVERNANCE_COPY.requestCountBudgets).not.toContain("GATEWAY_BUDGETS_ENABLED")
    expect(GATEWAY_ADMIN_GOVERNANCE_COPY.tokenCostLimits).toContain("bounded estimates")
    expect(GATEWAY_ADMIN_GOVERNANCE_COPY.tokenCostLimits).toContain("denied rather than guessed")
    expect(GATEWAY_ADMIN_GOVERNANCE_COPY.mcpAllowlist).toContain("capability names only")
    expect(GATEWAY_ADMIN_GOVERNANCE_COPY.mcpAllowlist).toContain("no off switch")
    expect(GATEWAY_ADMIN_GOVERNANCE_COPY.mcpAllowlist).not.toContain("GATEWAY_MCP_ALLOWLISTS_ENABLED")
    expect(GATEWAY_ADMIN_GOVERNANCE_COPY.ceGuardrailReadOnly).toContain("env-flag only")
    expect(GATEWAY_ADMIN_GOVERNANCE_COPY.failoverReadOnly).toContain("env/config only")
    expect(GATEWAY_ADMIN_GOVERNANCE_COPY.modelCapabilityVisibility).toContain("not Gateway runtime support")
    expect(GATEWAY_ADMIN_GOVERNANCE_COPY.whatThisDoesNotProve).toContain(
      "do not cover billing, exact-cache, SIEM/export",
    )
    expect(GATEWAY_ADMIN_GOVERNANCE_COPY.whatThisDoesNotProve).not.toMatch(/competitiveness|parity|GA|Enterprise Ready/)
    expect(GATEWAY_ADMIN_GOVERNANCE_BLOCKED_CONTROLS.map((item) => item.id)).toEqual([
      "exact_cache",
      "semantic_cache",
      "durable_metrics",
      "provider_wide_middleware",
      "raw_logs",
      "siem_export",
      "ce_guardrail_admin",
      "failover_admin",
    ])
  })

  it("rejects payloads that look like raw Gateway content", () => {
    expect(() => assertGatewayAdminGovernancePayloadNoLeak({ requestLimit: 10 })).not.toThrow()
    expect(() => assertGatewayAdminGovernancePayloadNoLeak({ prompt: "secret" })).toThrow()
    expect(() => assertGatewayAdminGovernancePayloadNoLeak({ toolArgs: {} })).toThrow()
  })
})
