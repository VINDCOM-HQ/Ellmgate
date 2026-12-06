import z from "zod"

export namespace ManagedSkill {
  const namePattern = /^[a-zA-Z0-9_-]+$/
  const reservedDeviceName = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i

  export const Name = z
    .string()
    .min(1)
    .max(128)
    .regex(namePattern)
    .refine((name) => !reservedDeviceName.test(name), { message: "Skill name is a reserved device name" })

  export const Info = z
    .object({
      id: z.string().uuid(),
      tenantId: z.string().uuid(),
      name: Name,
      description: z.string().min(1).max(512),
      content: z.string().min(1).max(102400),
      disabled: z.boolean().default(false),
      createdAt: z.string().datetime(),
      updatedAt: z.string().datetime(),
    })
    .meta({ ref: "ManagedSkill" })

  export type Info = z.infer<typeof Info>

  export const Create = z
    .object({
      name: Name,
      description: z.string().min(1).max(512),
      content: z.string().min(1).max(102400),
      disabled: z.boolean().default(false),
    })
    .meta({ ref: "ManagedSkillCreate" })

  export type Create = z.infer<typeof Create>

  export const Update = Create.partial().meta({ ref: "ManagedSkillUpdate" })
  export type Update = z.infer<typeof Update>

  export const Managed = z
    .object({
      name: Name,
      description: z.string(),
      content: z.string(),
    })
    .meta({ ref: "ManagedSkillManaged" })

  export type Managed = z.infer<typeof Managed>

  export function toManaged(skill: Info): Managed {
    return {
      name: skill.name,
      description: skill.description,
      content: skill.content,
    }
  }

  export function toSkillMd(skill: Managed): string {
    return ["---", `name: "${skill.name}"`, `description: "${skill.description}"`, "---", "", skill.content].join("\n")
  }
}
