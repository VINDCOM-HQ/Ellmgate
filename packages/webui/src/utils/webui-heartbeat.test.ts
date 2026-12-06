import { describe, it, expect, mock, afterEach } from "bun:test"
import { buildWebuiHeartbeatPayload, createWebuiHeartbeatRunner, webuiHeartbeatHostname } from "./webui-heartbeat"
import { DeviceHeartbeat } from "@vindcom/platform-core/device-api/heartbeat"
import { isUuidV7 } from "@vindcom/platform-core/http/request-id"

describe("webuiHeartbeatHostname", () => {
  it("encodes origin host and port for fleet uniqueness", () => {
    expect(webuiHeartbeatHostname("http://localhost:4455")).toBe("webui:localhost:4455")
    expect(webuiHeartbeatHostname("https://webui.example.com")).toBe("webui:webui.example.com:443")
  })
})

describe("buildWebuiHeartbeatPayload", () => {
  it("sets agentType webui and uptime from startedAt", () => {
    const startedAt = Date.now() - 125_000
    const payload = buildWebuiHeartbeatPayload("http://localhost:4455", "1.2.3", startedAt, 2)
    expect(payload.agentType).toBe("webui")
    expect(payload.agentVersion).toBe("1.2.3")
    expect(payload.sessionCount).toBe(2)
    expect(payload.hostname).toBe("webui:localhost:4455")
    expect(payload.machineUpn).toBe("http://localhost:4455")
    expect(payload.uptimeSeconds).toBeGreaterThanOrEqual(125)
    expect(DeviceHeartbeat.Request.safeParse(payload).success).toBe(true)
  })
})

describe("createWebuiHeartbeatRunner", () => {
  afterEach(() => {
    mock.restore()
  })

  it("POSTs heartbeat to admin console with bearer token", async () => {
    const fetchMock = mock(() => Promise.resolve(new Response(JSON.stringify({ configVersion: "1" }), { status: 200 })))
    const runner = createWebuiHeartbeatRunner({
      adminConsoleUrl: "http://localhost:5000",
      origin: "http://localhost:4455",
      agentVersion: "9.9.9",
      getBearerToken: () => "header.payload.signature",
      getSessionCount: () => 1,
      intervalMs: 60_000,
      fetchFn: fetchMock as unknown as typeof fetch,
    })

    runner.start()
    await new Promise((r) => setTimeout(r, 10))
    runner.stop()

    expect(fetchMock).toHaveBeenCalled()
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe("http://localhost:5000/api/v1/device/heartbeats")
    const headers = new Headers(init.headers)
    expect(headers.get("Authorization")).toBe("Bearer header.payload.signature")
    expect(headers.get("x-ellmgate-client")).toBe("webui/9.9.9; api=1; rev=1")
    expect(isUuidV7(headers.get("x-request-id") ?? "")).toBe(true)
    const body = DeviceHeartbeat.Request.parse(JSON.parse(String(init.body)))
    expect(body.agentType).toBe("webui")
    expect(body.hostname).toBe("webui:localhost:4455")
    expect(Object.keys(JSON.parse(String(init.body)))).not.toContain("usage")
  })
})
