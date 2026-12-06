import { ManagedSkill } from "@vindcom/platform-core/schemas/managed-skill"

export const SKILL_RENAME_REQUIRED_LABEL = "Rename required"

export type SkillRenameReason = "invalid_name" | "case_duplicate"

export const SKILL_RENAME_REASON_TEXT: Record<SkillRenameReason, string> = {
  invalid_name:
    "Agents do not receive this skill until it is renamed: use letters, numbers, hyphens or underscores, and not a reserved device name such as CON or NUL.",
  case_duplicate:
    "Agents do not receive this skill until it is renamed: its name differs only by case from an older enabled skill, which agents receive instead.",
}

export type SkillIdentity = {
  readonly id: string
  readonly name: string
  readonly disabled: boolean
  readonly createdAt: Date | string
}

export function skillNeedsRename(name: string): boolean {
  return !ManagedSkill.Name.safeParse(name).success
}

function createdAtMillis(value: Date | string): number {
  const millis = value instanceof Date ? value.getTime() : new Date(value).getTime()
  return Number.isNaN(millis) ? Number.POSITIVE_INFINITY : millis
}

function olderFirst(left: SkillIdentity, right: SkillIdentity): number {
  const leftCreated = createdAtMillis(left.createdAt)
  const rightCreated = createdAtMillis(right.createdAt)
  if (leftCreated < rightCreated) return -1
  if (leftCreated > rightCreated) return 1
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
}

export function skillRenameReasons(skills: readonly SkillIdentity[]): Map<string, SkillRenameReason> {
  const reasons = new Map<string, SkillRenameReason>()
  const keptByName = new Map<string, SkillIdentity>()
  const enabled = skills.filter((skill) => !skill.disabled)
  for (const skill of enabled) {
    if (skillNeedsRename(skill.name)) reasons.set(skill.id, "invalid_name")
  }
  const candidates = enabled.filter((skill) => !reasons.has(skill.id)).sort(olderFirst)
  for (const skill of candidates) {
    const key = skill.name.toLowerCase()
    if (keptByName.has(key)) {
      reasons.set(skill.id, "case_duplicate")
    } else {
      keptByName.set(key, skill)
    }
  }
  return reasons
}
