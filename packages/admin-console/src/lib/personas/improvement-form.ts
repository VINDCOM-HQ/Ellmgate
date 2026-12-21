import type { ImprovementTargeting } from "@vindcom/platform-core/schemas/improvement-targeting"

export interface ImprovementForm {
  enabled: boolean
  allAgents: boolean
  agents: string[]
  lessons: boolean
  userIds: string[]
  roleIds: string[]
  departmentIds: string[]
}

export function improvementForm(stored: ImprovementTargeting.Stored | null | undefined): ImprovementForm {
  const agents = stored?.policy.agents
  return {
    enabled: stored !== null && stored !== undefined,
    allAgents: agents === undefined || agents === "all",
    agents: Array.isArray(agents) ? [...agents] : [],
    lessons: stored?.policy.lessons ?? false,
    userIds: [...(stored?.audience?.userIds ?? [])],
    roleIds: [...(stored?.audience?.roleIds ?? [])],
    departmentIds: [...(stored?.audience?.departmentIds ?? [])],
  }
}

const listed = <K extends string>(key: K, ids: readonly string[]): Partial<Record<K, string[]>> =>
  ids.length === 0 ? {} : ({ [key]: [...ids] } as Partial<Record<K, string[]>>)

export function improvementValue(form: ImprovementForm): ImprovementTargeting.Stored | null {
  if (!form.enabled) return null
  const audience = {
    ...listed("userIds", form.userIds),
    ...listed("roleIds", form.roleIds),
    ...listed("departmentIds", form.departmentIds),
  }
  return {
    policy: { agents: form.allAgents ? "all" : [...form.agents], lessons: form.lessons },
    ...(Object.keys(audience).length === 0 ? {} : { audience }),
  }
}

export function improvementProblem(form: ImprovementForm): string | null {
  if (form.enabled && !form.allAgents && form.agents.length === 0) return "Choose at least one agent, or choose all agents."
  return null
}
