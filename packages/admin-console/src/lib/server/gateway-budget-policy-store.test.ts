import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  GATEWAY_BUDGET_POLICY_STORE_BOUNDARY,
  decideGatewayBudgetPolicy,
  decideInsufficientBudgetEstimate,
  getGatewayBudgetPolicyStoreBoundary,
  listGatewayBudgetPolicies,
  selectEffectiveBudgetPolicy,
  type GatewayBudgetPolicyDb,
  type GatewayBudgetPolicyRow,
  type GatewayBudgetPolicySafeEntry,
} from "./gateway-budget-policy-store"
import { gatewayBudgetPolicyTable } from "#schema"

const repoRoot = join((import.meta as ImportMeta & { dir: string }).dir, "../../../../..")
const storeSrc = readFileSync(
  join(repoRoot, "packages/admin-console/src/lib/server/gateway-budget-policy-store.ts"),
  "utf8",
)
const schemaSrc = readFileSync(join(repoRoot, "packages/admin-console/src/schema/gateway-budget-policy.sql.ts"), "utf8")
const migrationSql = readFileSync(
  join(repoRoot, "packages/admin-console/migrations/0149_add_gateway_budget_policy.sql"),
  "utf8",
)

const TENANT_A = "11111111-1111-4111-8111-111111111111"
const TENANT_B = "22222222-2222-4222-8222-222222222222"
const KEY_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const KEY_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"

function mockDb(rows: GatewayBudgetPolicyRow[]): () => GatewayBudgetPolicyDb {
  return () =>
    ({
      select: () => ({
        from: () => ({
          where: async () => rows,
        }),
      }),
    }) as unknown as GatewayBudgetPolicyDb
}

const tenantPolicy: GatewayBudgetPolicySafeEntry = {
  scopeType: "tenant",
  integrationAccessKeyId: null,
  provider: null,
  model: null,
  periodType: "daily",
  requestLimit: 100,
  tokenLimit: 1000,
  estimatedCostLimitMicroCents: 5000,
  hardLimitEnabled: true,
  policyVersion: "budget-hierarchy-v1",
}

const keyPolicy: GatewayBudgetPolicySafeEntry = {
  ...tenantPolicy,
  scopeType: "integration_key",
  integrationAccessKeyId: KEY_A,
  requestLimit: 10,
}

describe("gateway budget policy store", () => {
  it("exposes the DB-backed store boundary invariants", () => {
    const boundary = getGatewayBudgetPolicyStoreBoundary()
    expect(boundary).toEqual(GATEWAY_BUDGET_POLICY_STORE_BOUNDARY)
    expect(boundary.serverOnly).toBe(true)
    expect(boundary.dbBacked).toBe(true)
    expect(boundary.connectorCredentialsTouched).toBe(false)
    expect(boundary.rawPromptStored).toBe(false)
    expect(boundary.rawBodyStored).toBe(false)
    expect(boundary.arbitraryJsonPolicyBagsStored).toBe(false)
    expect(boundary.tableName).toBe("gateway_budget_policy")
    expect(storeSrc).toContain("listGatewayBudgetPolicies")
    expect(storeSrc).toContain("decideGatewayBudgetPolicy")
    expect(storeSrc).not.toContain("decideGatewayBudgetRequestCountOnly")
    expect(storeSrc).not.toContain("packages/gateway/src/routes")
    expect(schemaSrc).toContain('pgTable(\n  "gateway_budget_policy"')
    expect(schemaSrc).not.toContain("jsonb")
    expect(migrationSql).toContain('CREATE TABLE IF NOT EXISTS "gateway_budget_policy"')
    expect(migrationSql).not.toContain("prompt")
    expect(migrationSql).not.toContain("credential")
    expect(migrationSql).not.toContain("invoice")
  })

  it("returns enabled safe policies and prefers integration-key over tenant", async () => {
    const result = await listGatewayBudgetPolicies(
      { tenantId: TENANT_A, integrationAccessKeyId: KEY_A },
      {
        db: mockDb([
          {
            scopeType: "tenant",
            integrationAccessKeyId: null,
            provider: null,
            model: null,
            periodType: "daily",
            requestLimit: 100,
            tokenLimit: null,
            estimatedCostLimitMicroCents: null,
            hardLimitEnabled: true,
            enabled: true,
            policyVersion: "budget-hierarchy-v1",
          },
          {
            scopeType: "integration_key",
            integrationAccessKeyId: KEY_A,
            provider: "openai",
            model: "gpt-4o",
            periodType: "daily",
            requestLimit: 10,
            tokenLimit: 500,
            estimatedCostLimitMicroCents: 1000,
            hardLimitEnabled: true,
            enabled: true,
            policyVersion: "budget-hierarchy-v1",
          },
          {
            scopeType: "integration_key",
            integrationAccessKeyId: KEY_A,
            provider: null,
            model: null,
            periodType: "daily",
            requestLimit: 5,
            tokenLimit: null,
            estimatedCostLimitMicroCents: null,
            hardLimitEnabled: true,
            enabled: false,
            policyVersion: "budget-hierarchy-v1",
          },
        ]),
      },
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.empty).toBe(false)
    expect(result.policies).toHaveLength(2)
    const effective = selectEffectiveBudgetPolicy(result.policies, KEY_A)
    expect(effective?.scopeType).toBe("integration_key")
    expect(effective?.requestLimit).toBe(10)
    expect(JSON.stringify(result)).not.toContain("prompt")
    expect(JSON.stringify(result)).not.toContain("igk_")
    expect(JSON.stringify(result)).not.toContain("tool_args")
  })

  it("treats missing policy as empty allow/no-policy feed", async () => {
    const result = await listGatewayBudgetPolicies({ tenantId: TENANT_A }, { db: mockDb([]) })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.empty).toBe(true)
    expect(selectEffectiveBudgetPolicy(result.policies, null)).toBeNull()
  })

  it("rejects client-supplied authority and invalid ids", async () => {
    expect(
      (
        await listGatewayBudgetPolicies(
          {
            tenantId: TENANT_A,
            clientSuppliedTenantId: TENANT_B,
          },
          { db: mockDb([]) },
        )
      ).ok,
    ).toBe(false)
    expect(
      (
        await listGatewayBudgetPolicies(
          {
            tenantId: TENANT_A,
            clientSuppliedUserId: "user-1",
          },
          { db: mockDb([]) },
        )
      ).reasonCode,
    ).toBe("client_authority_rejected")
    expect(
      (
        await listGatewayBudgetPolicies(
          {
            tenantId: TENANT_A,
            clientSuppliedBudgetAuthority: "unlimited",
          },
          { db: mockDb([]) },
        )
      ).reasonCode,
    ).toBe("client_authority_rejected")
    expect((await listGatewayBudgetPolicies({ tenantId: "" })).reasonCode).toBe("missing_trusted_tenant")
    expect(
      (
        await listGatewayBudgetPolicies({
          tenantId: TENANT_A,
          integrationAccessKeyId: "not-a-uuid",
        })
      ).reasonCode,
    ).toBe("invalid_integration_access_key")
  })

  it("keeps tenant and optional integration-key scoping in the query contract", () => {
    expect(storeSrc).toContain("eq(gatewayBudgetPolicyTable.tenantId, query.tenantId)")
    expect(storeSrc).toContain("eq(gatewayBudgetPolicyTable.integrationAccessKeyId, keyId)")
    expect(storeSrc).toContain("eq(gatewayBudgetPolicyTable.enabled, true)")
    expect(gatewayBudgetPolicyTable).toBeTruthy()
  })

  it("returns query_failed when store throws", async () => {
    const result = await listGatewayBudgetPolicies(
      { tenantId: TENANT_A },
      {
        db: () =>
          ({
            select: () => ({
              from: () => ({
                where: async () => {
                  throw new Error("db down")
                },
              }),
            }),
          }) as unknown as GatewayBudgetPolicyDb,
      },
    )
    expect(result).toEqual({ ok: false, reasonCode: "query_failed" })
  })
})

describe("gateway budget decision helper", () => {
  it("allows when no policy and when under hard limits", () => {
    expect(
      decideGatewayBudgetPolicy({
        enabled: true,
        trustedTenantId: TENANT_A,
        policy: null,
        usage: { requestCount: 0, tokenCount: 0, estimatedCostMicroCents: 0 },
        estimatedImpact: { requestCount: 1, tokenCount: 10, estimatedCostMicroCents: 1 },
      }),
    ).toEqual({ kind: "no_policy" })

    expect(
      decideGatewayBudgetPolicy({
        enabled: true,
        trustedTenantId: TENANT_A,
        policy: tenantPolicy,
        usage: { requestCount: 10, tokenCount: 100, estimatedCostMicroCents: 100 },
        estimatedImpact: { requestCount: 1, tokenCount: 10, estimatedCostMicroCents: 1 },
      }),
    ).toEqual({ kind: "allow", appliedScope: "tenant" })
  })

  it("denies hard exceedance with safe class/code only", () => {
    const decision = decideGatewayBudgetPolicy({
      enabled: true,
      trustedTenantId: TENANT_A,
      policy: keyPolicy,
      usage: { requestCount: 10, tokenCount: 0, estimatedCostMicroCents: 0 },
      estimatedImpact: { requestCount: 1, tokenCount: 0, estimatedCostMicroCents: 0 },
    })
    expect(decision).toEqual({
      kind: "deny",
      class: "budget_exceeded",
      safeCode: "budget_exceeded",
      safeMessage: "Configured budget limit would be exceeded",
      requestLogOutcome: "client_error",
      requestLogErrorClass: "validation",
    })
    expect(JSON.stringify(decision)).not.toContain("prompt")
    expect(JSON.stringify(decision)).not.toContain("igk_")
    expect(JSON.stringify(decision)).not.toContain("policyVersion")
  })

  it("returns disabled and rejects client authority", () => {
    expect(
      decideGatewayBudgetPolicy({
        enabled: false,
        trustedTenantId: TENANT_A,
        policy: tenantPolicy,
        usage: { requestCount: 0, tokenCount: 0, estimatedCostMicroCents: 0 },
        estimatedImpact: { requestCount: 1, tokenCount: 0, estimatedCostMicroCents: 0 },
      }),
    ).toEqual({ kind: "disabled" })

    expect(
      decideGatewayBudgetPolicy({
        enabled: true,
        trustedTenantId: TENANT_A,
        clientSuppliedTenantId: TENANT_B,
        policy: tenantPolicy,
        usage: { requestCount: 0, tokenCount: 0, estimatedCostMicroCents: 0 },
        estimatedImpact: { requestCount: 1, tokenCount: 0, estimatedCostMicroCents: 0 },
      }).kind,
    ).toBe("deny")
  })

  it("ignores soft limits when hard_limit_enabled is false", () => {
    const soft = { ...tenantPolicy, hardLimitEnabled: false, requestLimit: 1 }
    expect(
      decideGatewayBudgetPolicy({
        enabled: true,
        trustedTenantId: TENANT_A,
        policy: soft,
        usage: { requestCount: 100, tokenCount: 0, estimatedCostMicroCents: 0 },
        estimatedImpact: { requestCount: 1, tokenCount: 0, estimatedCostMicroCents: 0 },
      }),
    ).toEqual({ kind: "allow", appliedScope: "tenant" })
  })

  it("returns insufficient_estimate when hard token/cost policy lacks estimate", () => {
    expect(
      decideInsufficientBudgetEstimate({
        enabled: true,
        trustedTenantId: TENANT_A,
        policy: { ...tenantPolicy, requestLimit: null, tokenLimit: 100 },
        estimateAvailable: false,
      }),
    ).toEqual({
      kind: "deny",
      class: "insufficient_estimate",
      safeCode: "budget_insufficient_estimate",
      safeMessage: "Budget estimate is insufficient for enforcement",
      requestLogOutcome: "gateway_error",
      requestLogErrorClass: "internal",
    })
    expect(
      decideInsufficientBudgetEstimate({
        enabled: true,
        trustedTenantId: TENANT_A,
        policy: { ...tenantPolicy, tokenLimit: null, estimatedCostLimitMicroCents: null },
        estimateAvailable: false,
      }),
    ).toBeNull()
  })
})

describe("gateway budget policy selection hardening", () => {
  it("prefers integration-key over tenant and more specific provider/model match", () => {
    const policies: GatewayBudgetPolicySafeEntry[] = [
      tenantPolicy,
      {
        ...tenantPolicy,
        provider: "openai",
        model: null,
        requestLimit: 50,
      },
      {
        ...keyPolicy,
        provider: "openai",
        model: "gpt-4o",
        requestLimit: 3,
      },
      {
        ...keyPolicy,
        provider: "openai",
        model: null,
        requestLimit: 7,
      },
    ]
    const selected = selectEffectiveBudgetPolicy(policies, KEY_A, {
      periodType: "daily",
      provider: "openai",
      model: "gpt-4o",
    })
    expect(selected?.scopeType).toBe("integration_key")
    expect(selected?.requestLimit).toBe(3)
    expect(selected?.model).toBe("gpt-4o")
  })

  it("filters by period and ignores mismatched provider/model policies", () => {
    const policies: GatewayBudgetPolicySafeEntry[] = [
      { ...tenantPolicy, periodType: "monthly", requestLimit: 999 },
      { ...tenantPolicy, provider: "anthropic", requestLimit: 20 },
      { ...tenantPolicy, requestLimit: 40 },
    ]
    expect(
      selectEffectiveBudgetPolicy(policies, null, {
        periodType: "daily",
        provider: "openai",
        model: "gpt-4o",
      })?.requestLimit,
    ).toBe(40)
    expect(
      selectEffectiveBudgetPolicy(policies, null, {
        periodType: "monthly",
      })?.requestLimit,
    ).toBe(999)
  })
})

describe("gateway budget admin writer validation", () => {
  it("requires at least one positive safe-integer limit without writing", async () => {
    const { upsertGatewayBudgetRequestCountPolicy } = await import("./gateway-budget-policy-store")
    const absent = await upsertGatewayBudgetRequestCountPolicy({
      tenantId: TENANT_A,
      integrationAccessKeyId: KEY_A,
      periodType: "daily",
      requestLimit: null,
    })
    expect(absent).toEqual({ ok: false, reasonCode: "invalid_limits" })

    const invalid = await upsertGatewayBudgetRequestCountPolicy({
      tenantId: TENANT_A,
      integrationAccessKeyId: KEY_A,
      periodType: "daily",
      requestLimit: 0,
    })
    expect(invalid).toEqual({ ok: false, reasonCode: "invalid_limits" })
    const overflow = await upsertGatewayBudgetRequestCountPolicy({
      tenantId: TENANT_A,
      integrationAccessKeyId: KEY_A,
      periodType: "daily",
      requestLimit: null,
      tokenLimit: Number.MAX_SAFE_INTEGER + 1,
    })
    expect(overflow).toEqual({ ok: false, reasonCode: "invalid_limits" })
  })
})
