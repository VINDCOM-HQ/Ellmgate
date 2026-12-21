import { expect, test } from "bun:test"
import {
  budgetFormFromPolicy,
  budgetPolicyBody,
  budgetScopeLabel,
  emptyBudgetForm,
  microCentsToUsdInput,
  parseBudgetInteger,
  parseBudgetUsd,
  sameBudgetTarget,
} from "./gateway-budget-form"

test("USD budgets convert exactly to micro-cents", () => {
  expect(parseBudgetUsd("0.10")).toBe(10_000_000)
  expect(parseBudgetUsd("12.34567891")).toBe(1_234_567_891)
  expect(parseBudgetUsd("0.00000001")).toBe(1)
  expect(parseBudgetUsd("")).toBeNull()
  for (const value of ["-1", "0", "1e3", "1.000000001", "9007199254740991", "NaN"]) {
    expect(() => parseBudgetUsd(value)).toThrow()
  }
})

test("request and token budgets distinguish omitted limits from invalid numbers", () => {
  expect(parseBudgetInteger("")).toBeNull()
  expect(parseBudgetInteger("1000")).toBe(1000)
  for (const value of ["0", "-1", "1.5", "NaN", "1e3", "9007199254740992"]) {
    expect(() => parseBudgetInteger(value)).toThrow()
  }
})

const form = {
  scopeType: "user" as const,
  integrationAccessKeyId: "",
  userId: "u1",
  roleId: "",
  departmentId: "",
  periodType: "daily",
  requestLimit: "10",
  tokenLimit: "",
  costUsd: "",
  provider: " OpenAI ",
  model: "",
  hardLimitEnabled: false,
  enabled: true,
}

test("a budget body names only the subject its scope needs", () => {
  expect(budgetPolicyBody(form)).toEqual({
    scopeType: "user",
    userId: "u1",
    periodType: "daily",
    requestLimit: 10,
    tokenLimit: null,
    estimatedCostLimitMicroCents: null,
    provider: "OpenAI",
    model: null,
    hardLimitEnabled: false,
    enabled: true,
  })
  expect(budgetPolicyBody({ ...form, scopeType: "tenant", userId: "u1" })).not.toHaveProperty("userId")
  expect(budgetPolicyBody({ ...form, scopeType: "role", roleId: "r1" })).toMatchObject({ roleId: "r1" })
  expect(budgetPolicyBody({ ...form, scopeType: "department", departmentId: "d1" })).toMatchObject({
    departmentId: "d1",
  })
  expect(budgetPolicyBody({ ...form, scopeType: "integration_key", integrationAccessKeyId: "k1" })).toMatchObject({
    integrationAccessKeyId: "k1",
  })
})

test("a budget body needs a subject for every scope except everyone and at least one limit", () => {
  expect(() => budgetPolicyBody({ ...form, userId: "" })).toThrow("Select a user")
  expect(() => budgetPolicyBody({ ...form, scopeType: "role" })).toThrow("Select a role")
  expect(() => budgetPolicyBody({ ...form, scopeType: "department" })).toThrow("Select a department")
  expect(() => budgetPolicyBody({ ...form, scopeType: "integration_key" })).toThrow("Select an integration key")
  expect(() => budgetPolicyBody({ ...form, requestLimit: "" })).toThrow("Set at least one budget limit")
})

test("a budget's subject is described in words", () => {
  const names = {
    users: new Map([["u1", "Ada"]]),
    roles: new Map([["r1", "Engineers"]]),
    departments: new Map([["d1", "Platform"]]),
    keys: new Map([["k1", "Nightly job"]]),
  }
  expect(
    budgetScopeLabel(
      { scopeType: "tenant", integrationAccessKeyId: null, userId: null, roleId: null, departmentId: null },
      names,
    ),
  ).toBe("Everyone")
  expect(
    budgetScopeLabel(
      { scopeType: "user", integrationAccessKeyId: null, userId: "u1", roleId: null, departmentId: null },
      names,
    ),
  ).toBe("User: Ada")
  expect(
    budgetScopeLabel(
      { scopeType: "role", integrationAccessKeyId: null, userId: null, roleId: "r1", departmentId: null },
      names,
    ),
  ).toBe("Role: Engineers")
  expect(
    budgetScopeLabel(
      { scopeType: "department", integrationAccessKeyId: null, userId: null, roleId: null, departmentId: "d9" },
      names,
    ),
  ).toBe("Department: d9")
  expect(
    budgetScopeLabel(
      { scopeType: "integration_key", integrationAccessKeyId: "k1", userId: null, roleId: null, departmentId: null },
      names,
    ),
  ).toBe("Integration key: Nightly job")
})

test("a new budget starts for everyone with a daily request cap, or for the key it was opened from", () => {
  expect(emptyBudgetForm()).toMatchObject({ scopeType: "tenant", integrationAccessKeyId: "", periodType: "daily", requestLimit: "1000", hardLimitEnabled: true, enabled: true })
  expect(emptyBudgetForm("k1")).toMatchObject({ scopeType: "integration_key", integrationAccessKeyId: "k1" })
})

const stored = {
  scopeType: "role",
  integrationAccessKeyId: null,
  userId: null,
  roleId: "r1",
  departmentId: null,
  periodType: "monthly",
  requestLimit: null,
  tokenLimit: 5000,
  estimatedCostLimitMicroCents: 1_250_000_000,
  provider: "openai",
  model: null,
  hardLimitEnabled: false,
  enabled: true,
}

test("a stored budget loads into the form and saves back to the same budget", () => {
  const loaded = budgetFormFromPolicy(stored)
  expect(loaded).toMatchObject({ scopeType: "role", roleId: "r1", periodType: "monthly", requestLimit: "", tokenLimit: "5000", costUsd: "12.5", provider: "openai", model: "", hardLimitEnabled: false })
  expect(budgetPolicyBody(loaded)).toEqual({
    scopeType: "role",
    roleId: "r1",
    periodType: "monthly",
    requestLimit: null,
    tokenLimit: 5000,
    estimatedCostLimitMicroCents: 1_250_000_000,
    provider: "openai",
    model: null,
    hardLimitEnabled: false,
    enabled: true,
  })
  expect(budgetFormFromPolicy({ ...stored, scopeType: "unknown" }).scopeType).toBe("tenant")
  expect(microCentsToUsdInput(null)).toBe("")
})

test("a new budget is recognised as replacing one with the same subject, period, provider and model", () => {
  const loaded = budgetFormFromPolicy(stored)
  expect(sameBudgetTarget(stored, loaded)).toBe(true)
  expect(sameBudgetTarget(stored, { ...loaded, provider: " OpenAI " })).toBe(true)
  expect(sameBudgetTarget(stored, { ...loaded, periodType: "daily" })).toBe(false)
  expect(sameBudgetTarget(stored, { ...loaded, roleId: "r2" })).toBe(false)
  expect(sameBudgetTarget(stored, { ...loaded, model: "gpt" })).toBe(false)
  expect(sameBudgetTarget(stored, { ...loaded, scopeType: "tenant" })).toBe(false)
})
