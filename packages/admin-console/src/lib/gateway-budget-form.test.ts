import { expect, test } from "bun:test"
import { budgetPolicyBody, budgetScopeLabel, parseBudgetInteger, parseBudgetUsd } from "./gateway-budget-form"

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
