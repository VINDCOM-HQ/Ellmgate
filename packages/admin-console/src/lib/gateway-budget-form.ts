export function parseBudgetInteger(value: string | number): number | null {
  const text = String(value).trim()
  if (!text) return null
  if (!/^[1-9]\d*$/.test(text)) throw new Error("Limits must be positive whole numbers")
  const result = Number(text)
  if (!Number.isSafeInteger(result)) throw new Error("Limit is too large")
  return result
}

export function parseBudgetUsd(value: string | number): number | null {
  const text = String(value).trim()
  if (!text) return null
  if (!/^(0|[1-9]\d*)(\.\d{1,8})?$/.test(text))
    throw new Error("Enter a positive USD amount with at most eight decimal places")
  const [whole, fraction = ""] = text.split(".")
  const result = BigInt(whole!) * 100_000_000n + BigInt(fraction.padEnd(8, "0"))
  if (result <= 0n || result > BigInt(Number.MAX_SAFE_INTEGER))
    throw new Error("Cost limit is outside the supported range")
  return Number(result)
}

export type BudgetScopeType = "tenant" | "integration_key" | "user" | "role" | "department"

export type BudgetFormValues = {
  scopeType: BudgetScopeType
  integrationAccessKeyId: string
  userId: string
  roleId: string
  departmentId: string
  periodType: string
  requestLimit: string
  tokenLimit: string
  costUsd: string
  provider: string
  model: string
  hardLimitEnabled: boolean
  enabled: boolean
}

type SubjectField = "integrationAccessKeyId" | "userId" | "roleId" | "departmentId"

const SUBJECTS: Readonly<Record<BudgetScopeType, { field: SubjectField; missing: string } | null>> = {
  tenant: null,
  integration_key: { field: "integrationAccessKeyId", missing: "Select an integration key" },
  user: { field: "userId", missing: "Select a user" },
  role: { field: "roleId", missing: "Select a role" },
  department: { field: "departmentId", missing: "Select a department" },
}

export function budgetPolicyBody(form: BudgetFormValues): Record<string, unknown> {
  const subject = SUBJECTS[form.scopeType]
  const subjectValue = subject ? form[subject.field].trim() : ""
  if (subject && !subjectValue) throw new Error(subject.missing)
  const limits = {
    requestLimit: parseBudgetInteger(form.requestLimit),
    tokenLimit: parseBudgetInteger(form.tokenLimit),
    estimatedCostLimitMicroCents: parseBudgetUsd(form.costUsd),
  }
  if (Object.values(limits).every((value) => value === null)) throw new Error("Set at least one budget limit")
  return {
    scopeType: form.scopeType,
    ...(subject ? { [subject.field]: subjectValue } : {}),
    periodType: form.periodType,
    ...limits,
    provider: form.provider.trim() || null,
    model: form.model.trim() || null,
    hardLimitEnabled: form.hardLimitEnabled,
    enabled: form.enabled,
  }
}

export type BudgetScopeNames = {
  users: ReadonlyMap<string, string>
  roles: ReadonlyMap<string, string>
  departments: ReadonlyMap<string, string>
  keys: ReadonlyMap<string, string>
}

export type BudgetScopeSubject = {
  scopeType: string
  integrationAccessKeyId: string | null
  userId: string | null
  roleId: string | null
  departmentId: string | null
}

export function budgetScopeLabel(policy: BudgetScopeSubject, names: BudgetScopeNames): string {
  const named = (map: ReadonlyMap<string, string>, id: string | null) => (id ? (map.get(id) ?? id) : "")
  switch (policy.scopeType) {
    case "user":
      return `User: ${named(names.users, policy.userId)}`
    case "role":
      return `Role: ${named(names.roles, policy.roleId)}`
    case "department":
      return `Department: ${named(names.departments, policy.departmentId)}`
    case "integration_key":
      return `Integration key: ${named(names.keys, policy.integrationAccessKeyId)}`
    default:
      return "Everyone"
  }
}
