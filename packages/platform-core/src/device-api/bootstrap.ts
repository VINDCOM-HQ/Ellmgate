import z from "zod"

export namespace DeviceBootstrap {
  export const PATH = "/api/v1/device/bootstrap"

  export const Request = z.strictObject({
    freshSignIn: z.boolean().optional(),
  })
  export type Request = z.infer<typeof Request>
}
