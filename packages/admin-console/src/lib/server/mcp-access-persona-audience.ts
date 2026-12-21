import { PersonaAvailability } from "#lib/server/agent-config/persona-availability.ts"
import { callerDepartmentIds } from "#lib/server/agent-config/caller-departments.ts"

export namespace McpPersonaAudience {
  export type Input = {
    readonly tenantId: string
    readonly personaName: string
    readonly userId: string
    readonly roleIds: readonly string[]
  }

  export async function admits(input: Input): Promise<boolean> {
    const [rows, departmentIds] = await Promise.all([
      PersonaAvailability.load(input.tenantId),
      callerDepartmentIds(input.tenantId, input.userId),
    ])
    const caller: PersonaAvailability.Caller = {
      tenantId: input.tenantId,
      userId: input.userId,
      roleIds: input.roleIds,
      departmentIds,
    }
    return PersonaAvailability.allowedFor(rows, caller).allows(input.personaName)
  }
}
