import { AgentsMd } from "@vindcom/platform-core/schemas/agents-md"

export type TemplateSummary = {
  id: string
  name: string
  description: string
  contentSha256: string
  isDefault: boolean
  bytes: number
  userAssignments: number
  roleAssignments: number
  updatedAt: string
}

export type TemplateForm = {
  id: string | null
  name: string
  description: string
  content: string
  isDefault: boolean
}

export type RoleAssignmentRow = { roleId: string; roleName: string; templateId: string }

export type ByteCounter = { bytes: number; limit: number; over: boolean; label: string }

export const EMPTY_TEMPLATE_FORM: TemplateForm = { id: null, name: "", description: "", content: "", isDefault: false }

export const STARTER_CONTENT = "# AGENTS.md\n\n## Project conventions\n\n- \n"

export function byteCounter(content: string): ByteCounter {
  const bytes = AgentsMd.contentByteLength(AgentsMd.normaliseContent(content))
  const limit = AgentsMd.MAX_CONTENT_BYTES
  return {
    bytes,
    limit,
    over: bytes > limit,
    label: `${bytes.toLocaleString("en-AU")} / ${limit.toLocaleString("en-AU")} bytes`,
  }
}

export function templateFormErrors(form: TemplateForm): string[] {
  const create = AgentsMd.TemplateCreate.safeParse({
    name: form.name,
    description: form.description,
    content: form.content,
    isDefault: form.isDefault,
  })
  return create.success ? [] : create.error.issues.map((issue) => issue.message)
}

export function templateRequestBody(form: TemplateForm) {
  return {
    name: form.name.trim(),
    description: form.description.trim(),
    content: form.content,
    isDefault: form.isDefault,
  }
}

export function moveRow<T>(rows: readonly T[], index: number, delta: -1 | 1): T[] {
  const target = index + delta
  if (index < 0 || index >= rows.length || target < 0 || target >= rows.length) return [...rows]
  return rows.map((row, position) => {
    if (position === index) return rows[target] as T
    if (position === target) return rows[index] as T
    return row
  })
}

export function removeRow<T>(rows: readonly T[], index: number): T[] {
  return rows.filter((_, position) => position !== index)
}

export function roleAssignmentsBody(rows: readonly RoleAssignmentRow[]) {
  return { assignments: rows.map((row) => ({ roleId: row.roleId, templateId: row.templateId })) }
}

export function sameRoleOrder(a: readonly RoleAssignmentRow[], b: readonly RoleAssignmentRow[]): boolean {
  return (
    a.length === b.length && a.every((row, i) => row.roleId === b[i]?.roleId && row.templateId === b[i]?.templateId)
  )
}

export function describeSource(source: AgentsMd.Source, roleName?: string): string {
  if (source === "user") return "Assigned directly to this user"
  if (source === "role") return roleName ? `Assigned to the role ${roleName}` : "Assigned to one of the user's roles"
  return "Organisation default"
}

export function shortSha(sha: string): string {
  return sha.slice(0, 12)
}
