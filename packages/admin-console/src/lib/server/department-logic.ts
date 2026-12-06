export interface MembershipWindow {
  isPrimary: boolean
  effectiveFrom: Date
  effectiveTo: Date | null
}

export function buildDepartmentPath(parentPath: string | null | undefined, departmentId: string): string {
  if (!parentPath || parentPath.length === 0) {
    return `/${departmentId}`
  }
  return `${parentPath.replace(/\/$/, "")}/${departmentId}`
}

export function isMembershipEffectiveAt(membership: MembershipWindow, at: Date): boolean {
  if (!membership.isPrimary) return false
  if (membership.effectiveFrom.getTime() > at.getTime()) return false
  if (membership.effectiveTo && membership.effectiveTo.getTime() <= at.getTime()) return false
  return true
}

export function selectPrimaryMembershipAt<T extends MembershipWindow>(memberships: readonly T[], at: Date): T | null {
  const active = memberships.filter((m) => isMembershipEffectiveAt(m, at))
  if (active.length === 0) return null
  return [...active].sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime())[0] ?? null
}

export function departmentSubtreePrefix(path: string): string {
  return path.endsWith("/") ? path : `${path}/`
}

export function pathMatchesSubtree(departmentPath: string, rootPath: string): boolean {
  if (departmentPath === rootPath) return true
  return departmentPath.startsWith(departmentSubtreePrefix(rootPath))
}

export interface ParsedImportRow {
  email: string
  departmentCode: string
  effectiveFrom?: string
}

export function parseDepartmentImportCsv(content: string): ParsedImportRow[] {
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
  if (lines.length === 0) return []

  const header = lines[0].toLowerCase()
  const hasHeader = header.includes("email") && header.includes("department")
  const dataLines = hasHeader ? lines.slice(1) : lines

  return dataLines
    .map((line): ParsedImportRow | null => {
      const parts = line.split(",").map((p) => p.trim())
      if (parts.length < 2) return null
      const [email, departmentCode, effectiveFrom] = parts
      if (!email || !departmentCode) return null
      return {
        email,
        departmentCode,
        ...(effectiveFrom ? { effectiveFrom } : {}),
      }
    })
    .filter((row): row is ParsedImportRow => row !== null)
}
