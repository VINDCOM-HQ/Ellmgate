import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test"

mock.module("./application-log-sink", () => {
  throw new Error("sink import exploded at /srv/app/build/server/chunks/application-log-sink.js")
})
mock.module("./rotating-log-file", () => ({
  RotatingLogFile: class {
    async write() {}
  },
}))

const { drainTelemetryLogs, localLogHealth, logger } = await import("./server-logger")

let errorSpy: ReturnType<typeof spyOn>
let infoSpy: ReturnType<typeof spyOn>

beforeEach(() => {
  errorSpy = spyOn(console, "error").mockImplementation(() => {})
  infoSpy = spyOn(console, "info").mockImplementation(() => {})
})

afterEach(() => {
  errorSpy.mockRestore()
  infoSpy.mockRestore()
})

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 10))
}

test("a failing database sink import is counted, backed off instead of re-imported per line, reported once and never rejects the drain", async () => {
  logger.info("first line")
  await settle()
  logger.info("second line")
  await settle()

  const sinkReports = errorSpy.mock.calls
    .map((call: unknown[]) => String(call[0]))
    .filter((line: string) => line.includes("application log sink unavailable"))
  expect(sinkReports).toHaveLength(1)
  const report = JSON.parse(sinkReports[0] ?? "{}") as Record<string, unknown>
  expect(report).toMatchObject({ level: "error", service: "admin-console" })
  expect(String(sinkReports[0])).not.toContain("/srv/app")
  expect(localLogHealth().applicationSinkFailures).toBe(1)
  expect(localLogHealth().applicationSinkDropped).toBeGreaterThanOrEqual(1)

  await expect(drainTelemetryLogs()).resolves.toBeDefined()
})

test("the logger never throws on hostile context values", () => {
  const trap = () => {
    throw new Error("trap")
  }
  const hostile = new Proxy({}, { get: trap, has: trap, ownKeys: trap, getPrototypeOf: trap })
  expect(() => logger.error("hostile", { error: hostile, nested: { hostile } })).not.toThrow()
  expect(() => logger.warn("hostile context", hostile)).not.toThrow()
  const line = errorSpy.mock.calls
    .map((call: unknown[]) => String(call[0]))
    .find((text: string) => text.includes('"hostile"'))
  expect(line).toContain("UnserializableError")
})
