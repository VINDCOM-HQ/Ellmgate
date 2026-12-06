import { z } from "zod"

export namespace ConfigLists {
  export const PATH = "/api/v1/config-lists"

  export const Key = z.enum(["plugin", "instructions", "skills"])
  export type Key = z.infer<typeof Key>

  const NonEmptyStrings = z.array(z.string().min(1))
  const SkillSources = z.strictObject({
    paths: z.array(z.string()),
    urls: z.array(z.string()),
  })

  export const Entries = z.union([NonEmptyStrings, SkillSources])
  export type Entries = z.infer<typeof Entries>

  export const Entry = z.strictObject({
    configKey: Key,
    entries: Entries,
  })
  export type Entry = z.infer<typeof Entry>

  export const Replacement: Readonly<Record<Key, z.ZodType<{ entries: Entries }>>> = {
    plugin: z.strictObject({ entries: NonEmptyStrings }),
    instructions: z.strictObject({ entries: NonEmptyStrings }),
    skills: z.strictObject({ entries: SkillSources }),
  }

  export function itemPath(key: Key): string {
    return `${PATH}/${key}`
  }
}
