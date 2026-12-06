import { z } from "zod"

export namespace Control {
  export const Id = z.string().regex(/^[a-z][a-z0-9-]*(\.[a-z0-9-]+)+$/)

  export const Surface = z.enum([
    "integration",
    "webui",
    "engine",
    "console-api",
    "console-ui",
    "tui",
    "desktop",
    "vscode",
    "bot",
  ])
  export type Surface = z.infer<typeof Surface>

  export const CASE_SURFACES: readonly Surface[] = ["integration", "webui", "engine", "console-api", "bot"]

  export const CASE_ONLY_SURFACES: readonly Surface[] = ["integration", "webui", "engine"]

  export const Edition = z.enum(["community", "enterprise"])
  export type Edition = z.infer<typeof Edition>

  export const Proof = z.strictObject({
    surface: Surface,
    test: z
      .string()
      .regex(/^[a-zA-Z0-9_./@()[\]+-]+$/)
      .refine((path) => !path.split("/").includes(".."), "a proof path may not climb out of the repository"),
    name: z.string().min(1),
  })
  export type Proof = z.infer<typeof Proof>

  export const Waiver = z.strictObject({
    surface: Surface,
    reason: z.string().min(20),
  })
  export type Waiver = z.infer<typeof Waiver>

  export const Entry = z
    .strictObject({
      id: Id,
      title: z.string().min(1),
      edition: Edition,
      enforcedBy: z.enum(["gateway", "engine", "console", "client", "bot"]),
      configuredAt: z.array(z.string().min(1)).min(1),
      surfaces: z.array(Surface).min(1),
      proofs: z.array(Proof).default([]),
      waivers: z.array(Waiver).default([]),
    })
    .superRefine((entry, context) => {
      const listed = new Set(entry.surfaces)
      for (const [index, item] of [...entry.proofs, ...entry.waivers].entries()) {
        if (!listed.has(item.surface))
          context.addIssue({
            code: "custom",
            path: ["surfaces"],
            message: `proof or waiver ${index} names ${item.surface}, which the control does not list`,
          })
      }
      for (const proof of entry.proofs) {
        if (CASE_ONLY_SURFACES.includes(proof.surface))
          context.addIssue({
            code: "custom",
            path: ["proofs"],
            message: `${proof.surface} is driven by conformance cases, so it needs a case, not a named test`,
          })
      }
    })
  export type Entry = z.infer<typeof Entry>

  export const File = z.strictObject({
    area: z.string().regex(/^[a-z][a-z0-9-]*$/),
    controls: z.array(Entry).min(1),
  })
}
