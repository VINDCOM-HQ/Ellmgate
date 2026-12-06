import { beforeEach, describe, expect, mock, test } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"

type Logged = { level: "warn" | "error"; message: string; context: Record<string, unknown> | undefined }
const logged: Logged[] = []

mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    debug: () => undefined,
    info: () => undefined,
    warn: (message: string, context?: Record<string, unknown>) => logged.push({ level: "warn", message, context }),
    error: (message: string, context?: Record<string, unknown>) => logged.push({ level: "error", message, context }),
  },
}))

const { ingestLossLevel, reportIngestNotRecorded } = await import("./internal-ingest-loss")

beforeEach(() => {
  logged.length = 0
})

describe("reportIngestNotRecorded", () => {
  test("a storage failure loses the gateway's record, which nothing retries, so it is an error", () => {
    const failure = new Error("connection terminated")
    reportIngestNotRecorded("dlp event not recorded", "gateway.dlpEvent", failure)
    expect(logged).toEqual([
      {
        level: "error",
        message: "dlp event not recorded",
        context: { event: "internal_ingest_not_recorded", stream: "gateway.dlpEvent", error: failure },
      },
    ])
  })

  test("a server ApiError is an error and carries its status", () => {
    reportIngestNotRecorded("mcp tool calls not recorded", "gateway.mcpToolCalls", new ApiError(503, "unavailable"))
    expect(logged[0]).toMatchObject({ level: "error", context: { status: 503 } })
  })

  test("a refused request (auth, licence, validation) is a warn, not an error", () => {
    for (const status of [400, 401, 403, 413]) expect(ingestLossLevel(new ApiError(status, "refused"))).toBe("warn")
    reportIngestNotRecorded("canary trip not recorded", "gateway.canaryTrips", new ApiError(401, "unauthorized"))
    expect(logged[0]).toMatchObject({ level: "warn", context: { status: 401, stream: "gateway.canaryTrips" } })
  })
})
