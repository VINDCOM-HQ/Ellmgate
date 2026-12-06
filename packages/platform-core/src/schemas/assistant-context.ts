import z from "zod"

export namespace AssistantContext {
  export const Payload = z
    .object({
      route: z.string().min(1).max(512),
      breadcrumbs: z.array(z.string().max(128)).max(16),
      pageTitle: z.string().max(256).optional(),
    })
    .meta({ ref: "AssistantContextPayload" })

  export type Payload = z.infer<typeof Payload>
}
