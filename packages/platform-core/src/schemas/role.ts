import z from "zod"
import { EffortPolicy } from "./effort-policy"
import { AdvisorConfig } from "./advisor-config"

export namespace Role {
  export const Permission = z
    .object({
      tools: z.record(z.string(), z.enum(["allow", "deny", "ask"])).default({}),
      filePatterns: z
        .array(
          z.object({
            pattern: z.string(),
            action: z.enum(["allow", "deny", "ask"]),
          }),
        )
        .default([]),
      models: z.array(z.string()).default([]),
      maxSessionDuration: z.number().int().positive().optional(),
      maxConcurrentSessions: z.number().int().positive().optional(),
      effortPolicy: EffortPolicy.Managed.optional(),
      advisorPolicy: AdvisorConfig.RoleOverride.optional(),
    })
    .meta({ ref: "RolePermission" })

  export type Permission = z.infer<typeof Permission>

  export const Info = z
    .object({
      id: z.string().uuid(),
      tenantId: z.string().uuid(),
      name: z.string().min(1).max(255),
      description: z.string().max(1000).optional(),
      entraGroupIds: z.array(z.string().uuid()),
      idpGroupIds: z.array(z.string()).default([]),
      permissions: Permission,
      isSystem: z.boolean().default(false),
      priority: z.number().int().default(0),
      createdAt: z.string().datetime(),
      updatedAt: z.string().datetime(),
    })
    .meta({ ref: "Role" })

  export type Info = z.infer<typeof Info>

  export const Create = Info.pick({
    name: true,
    description: true,
    entraGroupIds: true,
    idpGroupIds: true,
    permissions: true,
    priority: true,
  })
  export type Create = z.infer<typeof Create>

  export const Update = Create.partial()
  export type Update = z.infer<typeof Update>

  export function resolveFromGroups(roles: readonly Info[], userGroupIds: readonly string[]): Info[] {
    const groupSet = new Set(userGroupIds)
    return roles
      .filter((role) => role.entraGroupIds.some((gid) => groupSet.has(gid)))
      .sort((a, b) => a.priority - b.priority)
  }

  export function resolveFromIdpGroups(roles: readonly Info[], userGroupIds: readonly string[]): Info[] {
    const groupSet = new Set(userGroupIds)
    return roles
      .filter((role) => role.idpGroupIds.length === 0 || role.idpGroupIds.some((gid) => groupSet.has(gid)))
      .sort((a, b) => a.priority - b.priority)
  }
}
