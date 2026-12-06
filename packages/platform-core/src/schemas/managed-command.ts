import z from "zod"

export namespace ManagedCommand {
  const authoredFields = {
    name: z.string().min(1).max(128),
    template: z.string().min(1),
    description: z.string().max(512).optional(),
    agent: z.string().max(128).optional(),
    model: z.string().max(255).optional(),
    subtask: z.boolean().optional(),
  }

  export const Info = z
    .object({
      id: z.string().uuid(),
      tenantId: z.string().uuid(),
      ...authoredFields,
      createdAt: z.string().datetime(),
      updatedAt: z.string().datetime(),
    })
    .meta({ ref: "ManagedCommand" })

  export type Info = z.infer<typeof Info>

  export const Create = z.object(authoredFields).meta({ ref: "ManagedCommandCreate" })

  export type Create = z.infer<typeof Create>

  export const Update = Create.partial().meta({ ref: "ManagedCommandUpdate" })
  export type Update = z.infer<typeof Update>

  export const Managed = z
    .object({
      template: z.string(),
      description: z.optional(z.string()),
      agent: z.optional(z.string()),
      model: z.optional(z.string()),
      subtask: z.optional(z.boolean()),
    })
    .meta({ ref: "ManagedCommandManaged" })

  export type Managed = z.infer<typeof Managed>

  const filled = (value: string | undefined) => (value ? value : undefined)

  function withoutGaps(config: Managed): Managed {
    return Managed.parse(Object.fromEntries(Object.entries(config).filter(([, value]) => value !== undefined)))
  }

  export function toManaged(command: Info): { name: string; config: Managed } {
    return {
      name: command.name,
      config: withoutGaps({
        template: command.template,
        description: filled(command.description),
        agent: filled(command.agent),
        model: filled(command.model),
        subtask: command.subtask,
      }),
    }
  }
}
