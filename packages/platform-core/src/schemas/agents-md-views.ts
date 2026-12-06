import z from "zod"
import { AgentsMd } from "./agents-md"

export namespace AgentsMdViews {
  export const TemplateSummary = z.object({
    id: z.uuid(),
    name: z.string(),
    description: z.string(),
    contentSha256: z.string(),
    isDefault: z.boolean(),
    bytes: z.number().int().min(0),
    userAssignments: z.number().int().min(0),
    roleAssignments: z.number().int().min(0),
    updatedAt: z.string(),
  })

  export type TemplateSummary = z.infer<typeof TemplateSummary>

  export const TemplateDetail = z.object({
    id: z.uuid(),
    name: z.string(),
    description: z.string(),
    content: z.string(),
    isDefault: z.boolean(),
  })

  export type TemplateDetail = z.infer<typeof TemplateDetail>

  export const UserAssignment = z.object({
    userId: z.uuid(),
    displayName: z.string(),
    email: z.string(),
    templateId: z.uuid(),
    templateName: z.string(),
  })

  export const RoleAssignment = z.object({
    roleId: z.uuid(),
    roleName: z.string(),
    templateId: z.uuid(),
    templateName: z.string(),
    priority: z.number().int(),
  })

  export const Assignments = z.object({
    users: z.array(UserAssignment),
    roles: z.array(RoleAssignment),
    defaultTemplateId: z.uuid().nullable(),
  })

  export type Assignments = z.infer<typeof Assignments>

  export const Effective = z.object({
    user: z.object({ id: z.uuid(), displayName: z.string(), email: z.string() }),
    matchedRoles: z.array(z.object({ id: z.uuid(), name: z.string() })),
    groupsTested: z.array(z.string()),
    effective: z
      .object({
        templateId: z.uuid(),
        name: z.string(),
        sha256: z.string(),
        bytes: z.number().int().min(0),
        source: AgentsMd.Source,
        roleId: z.uuid().optional(),
      })
      .nullable(),
  })

  export type Effective = z.infer<typeof Effective>

  export const UserOption = z.object({
    id: z.uuid(),
    idpUserId: z.string().nullable().optional(),
    displayName: z.string(),
    email: z.string(),
  })

  export const RoleOption = z.object({ id: z.uuid(), name: z.string() })
}
