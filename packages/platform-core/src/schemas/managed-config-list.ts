import z from "zod"

export namespace ManagedConfigList {
  export const ConfigKey = z.enum(["instructions"])
  export type ConfigKey = z.infer<typeof ConfigKey>

  export const InstructionEntries = z.array(z.string().min(1)).default([])
  export type InstructionEntries = z.infer<typeof InstructionEntries>

  export const Info = z
    .object({
      id: z.string().uuid(),
      tenantId: z.string().uuid(),
      configKey: ConfigKey,
      entries: z.unknown(),
      createdAt: z.string().datetime(),
      updatedAt: z.string().datetime(),
    })
    .meta({ ref: "ManagedConfigList" })

  export type Info = z.infer<typeof Info>

  export const Upsert = z
    .object({
      configKey: ConfigKey,
      entries: z.unknown(),
    })
    .meta({ ref: "ManagedConfigListUpsert" })

  export type Upsert = z.infer<typeof Upsert>

  export function validateEntries(
    key: ConfigKey,
    entries: unknown,
  ): { success: true; data: unknown } | { success: false; error: string } {
    switch (key) {
      case "instructions": {
        const result = InstructionEntries.safeParse(entries)
        return result.success
          ? { success: true, data: result.data }
          : { success: false, error: "instruction entries must be a string array" }
      }
    }
  }

  export function toManaged(key: ConfigKey, entries: unknown): unknown {
    switch (key) {
      case "instructions":
        return InstructionEntries.parse(entries ?? [])
    }
  }
}
