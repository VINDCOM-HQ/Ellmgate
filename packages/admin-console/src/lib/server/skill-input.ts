import { z } from "zod"
import { ManagedSkill } from "@vindcom/platform-core/schemas/managed-skill"

export namespace SkillInput {
  export const Update = z
    .strictObject({
      name: ManagedSkill.Name,
      description: z.string().min(1).max(512),
      content: z.string().min(1).max(102400),
      disabled: z.boolean(),
    })
    .partial()
  export type Update = z.infer<typeof Update>
}
