import z from "zod"

export namespace GatewayDeviceHeartbeat {
  export const REPORTING_VERSION = 2
  export const MAX_COUNTER = 1_000_000_000
  export const MAX_INSTANCE_ID_LENGTH = 128
  export const MAX_GATEWAY_VERSION_LENGTH = 64
  export const MAX_BODY_BYTES = 4 * 1024
  export const MAX_WINDOW_MS = 30 * 86_400_000
  export const HEARTBEAT_CAPABILITY = "device-refusal-heartbeat-v1"

  const Counter = z.number().int().min(0).max(MAX_COUNTER)
  const Instant = z.string().datetime()

  export const Evaluated = z.strictObject({ enforce: Counter, report: Counter })
  export type Evaluated = z.infer<typeof Evaluated>

  export const Dropped = z.strictObject({ queueFull: Counter, windowCap: Counter, deliveryFailed: Counter })
  export type Dropped = z.infer<typeof Dropped>

  export const Heartbeat = z
    .strictObject({
      instanceId: z
        .string()
        .min(1)
        .max(MAX_INSTANCE_ID_LENGTH)
        .regex(/^[\x21-\x7e]+$/),
      gatewayVersion: z
        .string()
        .min(1)
        .max(MAX_GATEWAY_VERSION_LENGTH)
        .regex(/^[0-9A-Za-z.+-]+$/),
      reportingVersion: z.number().int().min(1).max(1000),
      windowStart: Instant,
      windowEnd: Instant,
      evaluated: Evaluated,
      refused: Counter,
      wouldRefuse: Counter,
      dropped: Dropped,
      droppedRequests: Counter,
    })
    .refine(
      (heartbeat) => {
        const span = Date.parse(heartbeat.windowEnd) - Date.parse(heartbeat.windowStart)
        return span >= 0 && span <= MAX_WINDOW_MS
      },
      { message: "The window must end after it starts and span at most 30 days", path: ["windowEnd"] },
    )
  export type Heartbeat = z.infer<typeof Heartbeat>

  export function droppedRecords(heartbeat: Pick<Heartbeat, "dropped">): number {
    return heartbeat.dropped.queueFull + heartbeat.dropped.windowCap + heartbeat.dropped.deliveryFailed
  }

  export function predatesReporting(reportingVersion: number): boolean {
    return reportingVersion < REPORTING_VERSION
  }
}
