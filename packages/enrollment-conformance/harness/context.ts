import { z } from "zod"
import { Timing } from "./timing"

const Port = z.coerce.number().int().min(1024).max(65535)
const NonEmpty = z.string().min(1)

const Environment = z.object({
  CONFORMANCE_CONSOLE_URL: z.string().url(),
  CONFORMANCE_DATABASE_ADMIN_URL: z
    .string()
    .url()
    .refine((value) => /test/i.test(new URL(value).pathname), {
      message: "the console database name must contain 'test'",
    }),
  CONFORMANCE_ENGINE_BIN: NonEmpty,
  CONFORMANCE_GATEWAY_BIN: NonEmpty,
  CONFORMANCE_GATEWAY_DATABASE_URL: z
    .string()
    .url()
    .refine((value) => /test/i.test(new URL(value).pathname), {
      message: "the gateway database name must contain 'test'",
    }),
  CONFORMANCE_GATEWAY_REDIS_URL: z.string().url(),
  CONFORMANCE_GATEWAY_TO_CONSOLE_TOKEN: z.string().min(32),
  CONFORMANCE_CONSOLE_TO_GATEWAY_TOKEN: z.string().min(32),
  CONFORMANCE_GATEWAY_ENCRYPTION_KEY: z.string().min(32),
  CONFORMANCE_GATEWAY_PORT: Port,
  CONFORMANCE_PROXY_PORT: Port,
  CONFORMANCE_FAULT_PROXY_PORT: Port,
  CONFORMANCE_GATEWAY_METRICS_PORT: Port,
  CONFORMANCE_WORK_DIR: NonEmpty,
  CONFORMANCE_ARTIFACT_DIR: NonEmpty,
  CONFORMANCE_MACHINE_MODE: z.enum(["sudo", "elevated"]),
  CONFORMANCE_SCHEDULE: z.string().min(1).max(32).default("pull_request"),
  CONFORMANCE_RUNS: z.string().optional(),
})

export type ConformanceConfig = {
  readonly consoleUrl: string
  readonly databaseAdminUrl: string
  readonly engineBinary: string
  readonly gatewayBinary: string
  readonly gatewayDatabaseUrl: string
  readonly gatewayRedisUrl: string
  readonly gatewayToConsoleToken: string
  readonly consoleToGatewayToken: string
  readonly gatewayEncryptionKey: string
  readonly gatewayPort: number
  readonly gatewayMetricsPort: number
  readonly proxyUrl: string
  readonly proxyPort: number
  readonly faultProxyUrl: string
  readonly faultProxyPort: number
  readonly workDir: string
  readonly artifactDir: string
  readonly machineMode: "sudo" | "elevated"
  readonly schedule: string
  readonly runs: number
}

export namespace Conformance {
  export function gate(env: Record<string, string | undefined>): "run" | "skip" {
    if (env.ENROLLMENT_CONFORMANCE === "1") return "run"
    if (env.CONFORMANCE_REQUIRED === "1") {
      throw new Error("the enrolment conformance journey is required here but ENROLLMENT_CONFORMANCE=1 is not set")
    }
    return "skip"
  }

  export function config(env: Record<string, string | undefined>): ConformanceConfig {
    const parsed = Environment.safeParse(env)
    if (!parsed.success) {
      const names = [...new Set(parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`))]
      throw new Error(`the conformance environment is incomplete or invalid: ${names.join("; ")}`)
    }
    const value = parsed.data
    const ports = [
      value.CONFORMANCE_GATEWAY_PORT,
      value.CONFORMANCE_GATEWAY_METRICS_PORT,
      value.CONFORMANCE_PROXY_PORT,
      value.CONFORMANCE_FAULT_PROXY_PORT,
    ]
    if (new Set(ports).size !== ports.length)
      throw new Error("the gateway, gateway metrics, proxy and fault proxy ports must be distinct")
    return {
      consoleUrl: value.CONFORMANCE_CONSOLE_URL.replace(/\/+$/, ""),
      databaseAdminUrl: value.CONFORMANCE_DATABASE_ADMIN_URL,
      engineBinary: value.CONFORMANCE_ENGINE_BIN,
      gatewayBinary: value.CONFORMANCE_GATEWAY_BIN,
      gatewayDatabaseUrl: value.CONFORMANCE_GATEWAY_DATABASE_URL,
      gatewayRedisUrl: value.CONFORMANCE_GATEWAY_REDIS_URL,
      gatewayToConsoleToken: value.CONFORMANCE_GATEWAY_TO_CONSOLE_TOKEN,
      consoleToGatewayToken: value.CONFORMANCE_CONSOLE_TO_GATEWAY_TOKEN,
      gatewayEncryptionKey: value.CONFORMANCE_GATEWAY_ENCRYPTION_KEY,
      gatewayPort: value.CONFORMANCE_GATEWAY_PORT,
      gatewayMetricsPort: value.CONFORMANCE_GATEWAY_METRICS_PORT,
      proxyUrl: `http://127.0.0.1:${value.CONFORMANCE_PROXY_PORT}`,
      proxyPort: value.CONFORMANCE_PROXY_PORT,
      faultProxyUrl: `http://127.0.0.1:${value.CONFORMANCE_FAULT_PROXY_PORT}`,
      faultProxyPort: value.CONFORMANCE_FAULT_PROXY_PORT,
      workDir: value.CONFORMANCE_WORK_DIR,
      artifactDir: value.CONFORMANCE_ARTIFACT_DIR,
      machineMode: value.CONFORMANCE_MACHINE_MODE,
      schedule: value.CONFORMANCE_SCHEDULE,
      runs: Timing.runsFor(value.CONFORMANCE_SCHEDULE, value.CONFORMANCE_RUNS),
    }
  }
}
