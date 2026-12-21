import { and, asc, eq, notLike } from "drizzle-orm"
import { db } from "#db"
import { agentPersonaTable, departmentTable, managedSkillTable, roleTable, userTable } from "#schema"
import { INTEGRATION_IDP_PREFIX } from "#lib/server/integration-service-user.ts"
import { BuiltInHarnesses } from "#lib/server/built-in-harnesses.ts"
import { EngineBuiltInAgents } from "#lib/server/engine-built-in-agents.ts"
import type { AudienceTargets } from "#lib/personas/availability-form.ts"
import type { PersonaEditorOptions } from "#lib/personas/editor-options.ts"

const PICKER_LIMIT = 2000

export async function loadAudienceTargets(tenantId: string): Promise<AudienceTargets> {
  const [users, roles, departments] = await Promise.all([
    db()
      .select({ id: userTable.id, displayName: userTable.displayName, email: userTable.email })
      .from(userTable)
      .where(
        and(
          eq(userTable.tenantId, tenantId),
          eq(userTable.enabled, true),
          notLike(userTable.idpUserId, `${INTEGRATION_IDP_PREFIX}%`),
        ),
      )
      .orderBy(asc(userTable.displayName))
      .limit(PICKER_LIMIT),
    db().select({ id: roleTable.id, name: roleTable.name }).from(roleTable).where(eq(roleTable.tenantId, tenantId)).orderBy(asc(roleTable.name)),
    db()
      .select({ id: departmentTable.id, name: departmentTable.name, path: departmentTable.path })
      .from(departmentTable)
      .where(eq(departmentTable.tenantId, tenantId))
      .orderBy(asc(departmentTable.path))
      .limit(PICKER_LIMIT),
  ])
  return {
    users: users.map((user) => ({ id: user.id, label: user.displayName ?? user.email ?? user.id, detail: user.email ?? undefined })),
    roles: roles.map((role) => ({ id: role.id, label: role.name })),
    departments: departments.map((department) => ({ id: department.id, label: department.name, detail: department.path })),
  }
}

export async function loadPersonaEditorData(tenantId: string): Promise<PersonaEditorOptions> {
  const [audience, skills, personas] = await Promise.all([
    loadAudienceTargets(tenantId),
    db()
      .select({ name: managedSkillTable.name })
      .from(managedSkillTable)
      .where(and(eq(managedSkillTable.tenantId, tenantId), eq(managedSkillTable.disabled, false)))
      .orderBy(asc(managedSkillTable.name)),
    db()
      .select({ name: agentPersonaTable.name })
      .from(agentPersonaTable)
      .where(eq(agentPersonaTable.tenantId, tenantId))
      .orderBy(asc(agentPersonaTable.name)),
  ])
  return {
    audience,
    knownTools: BuiltInHarnesses.knownTools(),
    skills: skills.map((skill) => skill.name),
    agentNames: [...new Set([...EngineBuiltInAgents.NAMES, ...personas.map((persona) => persona.name)])],
    builtInHarnesses: BuiltInHarnesses.all(),
  }
}
