import { z } from "zod"

export namespace CommandInput {
  export const Create = z
    .object({
      name: z.string().min(1).max(128),
      template: z.string().min(1),
      description: z.string().max(512).optional(),
      agent: z.string().max(128).optional(),
      model: z.string().max(255).optional(),
      subtask: z.boolean().optional(),
    })
    .strict()
  export type Create = z.infer<typeof Create>

  export const Update = z
    .object({
      name: z.string().min(1).max(128),
      template: z.string().min(1),
      description: z.string().max(512).optional(),
      agent: z.string().max(128).optional(),
      model: z.string().max(255).optional(),
      subtask: z.boolean(),
    })
    .partial()
    .strict()
  export type Update = z.infer<typeof Update>
}
