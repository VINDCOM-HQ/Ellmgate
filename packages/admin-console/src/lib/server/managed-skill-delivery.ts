import { skillRenameReasons, type SkillRenameReason } from "#lib/skill-name.ts"
import { logger } from "#lib/server/server-logger.ts"

type SkillRow = {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly content: string
  readonly disabled: boolean
  readonly createdAt: Date | string
}

export type DeliveredSkill = {
  readonly name: string
  readonly description: string
  readonly content: string
}

const loggedDroppedSkills = new Set<string>()

export function resetDroppedSkillLog(): void {
  loggedDroppedSkills.clear()
}

function logDroppedOnce(tenantId: string, skillId: string, reason: SkillRenameReason): void {
  const key = `${skillId}:${reason}`
  if (loggedDroppedSkills.has(key)) return
  loggedDroppedSkills.add(key)
  logger.warn("managed skill not delivered: name must be renamed", { tenantId, skillId, reason })
}

export function deliverableSkills(rows: readonly SkillRow[], tenantId: string): DeliveredSkill[] {
  const reasons = skillRenameReasons(rows)
  return rows
    .filter((row) => !row.disabled)
    .filter((row) => {
      const reason = reasons.get(row.id)
      if (reason === undefined) return true
      logDroppedOnce(tenantId, row.id, reason)
      return false
    })
    .map((row) => ({ name: row.name, description: row.description, content: row.content }))
}
