import z from "zod"
import { HouseTimestamp } from "../schemas/house-timestamp"

export namespace DeviceConfigEvents {
  export const PATH = "/api/v1/device/events"
  export const MAX_SOURCE_LENGTH = 64

  export const ConfigChanged = z.strictObject({
    source: z
      .string()
      .min(1)
      .max(MAX_SOURCE_LENGTH)
      .regex(/^[A-Za-z0-9_-]+$/),
    changedAt: HouseTimestamp.Schema,
  })
  export type ConfigChanged = z.infer<typeof ConfigChanged>
}
