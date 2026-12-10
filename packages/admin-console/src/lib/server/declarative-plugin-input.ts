import { z } from "zod"

export namespace DeclarativePluginInput {
  const NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/

  export const Update = z
    .object({
      name: z.string().min(1).max(128).regex(NAME_PATTERN).optional(),
      description: z.string().max(512).optional(),
      manifest: z.record(z.string(), z.unknown()).optional(),
      allowedHosts: z.array(z.string().min(1)).max(64).optional(),
      secrets: z.record(z.string(), z.string()).optional(),
      enabled: z.boolean().optional(),
    })
    .strict()
  export type Update = z.infer<typeof Update>
}
