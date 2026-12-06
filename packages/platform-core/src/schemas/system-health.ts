import z from "zod"

export namespace SystemHealth {
  export const Liveness = z.strictObject({ status: z.literal("ok") })
  export type Liveness = z.infer<typeof Liveness>

  export const ReadinessDependency = z.enum(["database"])
  export type ReadinessDependency = z.infer<typeof ReadinessDependency>

  export const Readiness = z.discriminatedUnion("status", [
    z.strictObject({ status: z.literal("ok") }),
    z.strictObject({ status: z.literal("unavailable"), dependency: ReadinessDependency }),
  ])
  export type Readiness = z.infer<typeof Readiness>

  export const ProbeState = z.enum(["connected", "disconnected"])
  export type ProbeState = z.infer<typeof ProbeState>

  export const Probe = z.discriminatedUnion("state", [
    z.strictObject({ state: z.literal("connected"), latencyMs: z.number().int().nonnegative() }),
    z.strictObject({ state: z.literal("disconnected"), latencyMs: z.null() }),
  ])
  export type Probe = z.infer<typeof Probe>

  export const Diagnostics = z.strictObject({
    database: Probe,
    redis: Probe,
    ssoConfigured: z.boolean(),
  })
  export type Diagnostics = z.infer<typeof Diagnostics>

  export const DiagnosticsResponse = z.strictObject({ data: Diagnostics })
  export type DiagnosticsResponse = z.infer<typeof DiagnosticsResponse>

  export const READY_RETRY_AFTER_SECONDS = 5
}
