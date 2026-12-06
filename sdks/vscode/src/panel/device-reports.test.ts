import { describe, expect, it } from "bun:test"
import { deviceReportsOf, fetchDeviceReports } from "./device-reports"
import { MAX_DEVICE_REPORTS, parseHostMessage } from "./protocol"
import { operationOf, recordedExchange } from "./engine-exchanges.test-support"

function answerOf(name: string) {
  const exchange = recordedExchange("listDeviceReports", name)
  return { status: exchange.response.status, body: exchange.response.body }
}

describe("deviceReportsOf", () => {
  it("reads the Enterprise engine's Shadow AI report", () => {
    const { status, body } = answerOf("inventory")
    const reports = deviceReportsOf(status, body)
    expect(reports.map((report) => report.kind)).toEqual(["shadow_ai_inventory"])
    expect(reports[0]?.items.map((item) => item.name)).toEqual(["Ollama CLI"])
  })

  it("reads nothing from a Community engine, a refusal or an unexpected reply", () => {
    const { status, body } = answerOf("basic")
    expect(deviceReportsOf(status, body)).toEqual([])
    expect(deviceReportsOf(500, { error: { code: "internal_error" } })).toEqual([])
    expect(deviceReportsOf(200, { data: [{ kind: "shadow_ai_inventory", status: "lost" }] })).toEqual([])
  })

  it("keeps at most the number of reports the panel accepts", () => {
    const { body } = answerOf("inventory")
    const report = (body as { data: unknown[] }).data[0]
    const many = { data: Array.from({ length: MAX_DEVICE_REPORTS + 3 }, () => report) }
    const reports = deviceReportsOf(200, many)
    expect(reports).toHaveLength(MAX_DEVICE_REPORTS)
    expect(parseHostMessage({ type: "device_reports.changed", reports })?.type).toBe("device_reports.changed")
  })
})

describe("fetchDeviceReports", () => {
  it("reads the device reports with the client handshake and no workspace", async () => {
    const seen: Array<{ url: string; method: string; headers: Record<string, string> }> = []
    const reports = await fetchDeviceReports(
      { baseUrl: "http://127.0.0.1:4096/", authHeader: "Basic abc" },
      async (url, init) => {
        seen.push({ url, method: init.method, headers: init.headers })
        const { status, body } = answerOf("inventory")
        return { status, json: async () => body }
      },
    )
    expect(reports).toHaveLength(1)
    expect(seen).toHaveLength(1)
    expect(operationOf("GET", new URL(seen[0].url).pathname)).toBe("listDeviceReports")
    expect(seen[0].headers["x-ellmgate-client"]).toMatch(/^vscode\/[A-Za-z0-9.+-]+; api=1; rev=1$/)
    expect(seen[0].headers.Authorization).toBe("Basic abc")
    expect(seen[0].headers["x-ellmgate-workspace"]).toBeUndefined()
  })

  it("shows nothing when the engine cannot be reached or the reply is not JSON", async () => {
    const target = { baseUrl: "http://127.0.0.1:1", authHeader: undefined }
    expect(
      await fetchDeviceReports(target, async () => {
        throw new Error("refused")
      }),
    ).toEqual([])
    expect(
      await fetchDeviceReports(target, async () => ({
        status: 200,
        json: async () => {
          throw new Error("not json")
        },
      })),
    ).toEqual([])
  })
})
