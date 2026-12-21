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

export function microCentsToUsdInput(microCents: number | null | undefined): string {
  if (microCents === null || microCents === undefined || microCents <= 0) return ""
  const whole = Math.floor(microCents / 100_000_000)
  const fraction = String(microCents % 100_000_000)
    .padStart(8, "0")
    .replace(/0+$/, "")
  return fraction ? `${whole}.${fraction}` : String(whole)
}

export const BUDGET_SCOPE_TYPES = ["tenant", "user", "role", "department", "integration_key"] as const

export type BudgetScopeType = (typeof BUDGET_SCOPE_TYPES)[number]

export function isBudgetScopeType(value: string): value is BudgetScopeType {
  return (BUDGET_SCOPE_TYPES as readonly string[]).includes(value)
}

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

export function emptyBudgetForm(integrationKeyId: string | null = null): BudgetFormValues {
  return {
    scopeType: integrationKeyId ? "integration_key" : "tenant",
    integrationAccessKeyId: integrationKeyId ?? "",
    userId: "",
    roleId: "",
    departmentId: "",
    periodType: "daily",
    requestLimit: "1000",
    tokenLimit: "",
    costUsd: "",
    provider: "",
    model: "",
    hardLimitEnabled: true,
    enabled: true,
  }
}

export type BudgetPolicyRecord = BudgetScopeSubject & {
  periodType: string
  requestLimit: number | null
  tokenLimit: number | null
  estimatedCostLimitMicroCents: number | null
  provider: string | null
  model: string | null
  hardLimitEnabled: boolean
  enabled: boolean
}

export function budgetFormFromPolicy(policy: BudgetPolicyRecord): BudgetFormValues {
  return {
    scopeType: isBudgetScopeType(policy.scopeType) ? policy.scopeType : "tenant",
    integrationAccessKeyId: policy.integrationAccessKeyId ?? "",
    userId: policy.userId ?? "",
    roleId: policy.roleId ?? "",
    departmentId: policy.departmentId ?? "",
    periodType: policy.periodType === "monthly" ? "monthly" : "daily",
    requestLimit: policy.requestLimit == null ? "" : String(policy.requestLimit),
    tokenLimit: policy.tokenLimit == null ? "" : String(policy.tokenLimit),
    costUsd: microCentsToUsdInput(policy.estimatedCostLimitMicroCents),
    provider: policy.provider ?? "",
    model: policy.model ?? "",
    hardLimitEnabled: policy.hardLimitEnabled,
    enabled: policy.enabled,
  }
}

function budgetName(value: string | null): string {
  return (value ?? "").trim().toLowerCase()
}

export function sameBudgetTarget(
  policy: BudgetScopeSubject & { periodType: string; provider: string | null; model: string | null },
  form: BudgetFormValues,
): boolean {
  if (policy.scopeType !== form.scopeType || policy.periodType !== form.periodType) return false
  const subject = SUBJECTS[form.scopeType]
  if (subject && (policy[subject.field] ?? "") !== form[subject.field].trim()) return false
  return budgetName(policy.provider) === budgetName(form.provider) && budgetName(policy.model) === budgetName(form.model)
}
