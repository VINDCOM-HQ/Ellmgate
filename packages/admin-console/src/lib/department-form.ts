export type DepartmentForm = {
  readonly name: string
  readonly code: string
  readonly costCentre: string
  readonly glAccount: string
  readonly parentDepartmentId: string
}

export type DepartmentPayload = {
  readonly name: string
  readonly code?: string
  readonly costCentre: string
  readonly glAccount?: string | null
  readonly parentDepartmentId?: string | null
}

function optional(value: string, mode: "create" | "edit"): { value?: string | null } {
  const trimmed = value.trim()
  if (trimmed) return { value: trimmed }
  return mode === "edit" ? { value: null } : {}
}

export function departmentPayload(form: DepartmentForm, mode: "create" | "edit"): DepartmentPayload {
  const glAccount = optional(form.glAccount, mode)
  const parent = optional(form.parentDepartmentId, mode)
  return {
    name: form.name.trim(),
    ...(mode === "create" ? { code: form.code.trim() } : {}),
    costCentre: form.costCentre.trim(),
    ...("value" in glAccount ? { glAccount: glAccount.value } : {}),
    ...("value" in parent ? { parentDepartmentId: parent.value } : {}),
  }
}
