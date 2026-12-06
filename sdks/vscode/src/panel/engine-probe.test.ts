import { describe, expect, it } from "bun:test"
import { UPDATE_ENGINE_TEXT, UPDATE_EXTENSION_TEXT, probeEngine, probeOutcome } from "./engine-probe"
import { operationOf, recordedExchange } from "./engine-exchanges.test-support"

function answerOf(name: string) {
  const exchange = recordedExchange("getSystemVersion", name)
  return { status: exchange.response.status, body: exchange.response.body }
}

describe("probeOutcome", () => {
  it("is ready for an engine that serves API 1", () => {
    const { status, body } = answerOf("stable")
    expect(probeOutcome(status, body)).toEqual({ kind: "ready", engineVersion: "0.1.0" })
  })

  it("asks to update the extension when the engine refuses this client", () => {
    const { status, body } = answerOf("client-api-unsupported")
    expect(probeOutcome(status, body)).toEqual({ kind: "refused", message: UPDATE_EXTENSION_TEXT })
  })

  it("asks to update Ellmgate when the engine is older than this client", () => {
    const { status, body } = answerOf("client-too-new")
    expect(probeOutcome(status, body)).toEqual({ kind: "refused", message: UPDATE_ENGINE_TEXT })
    expect(probeOutcome(404, undefined)).toEqual({ kind: "refused", message: UPDATE_ENGINE_TEXT })
  })

  it("refuses an engine that reports another API version", () => {
    const { body } = answerOf("stable")
    const current = (body as { data: Record<string, unknown> }).data
    const other = { data: { ...current, api: { version: 2, revision: 1 } } }
    expect(probeOutcome(200, other)).toEqual({ kind: "refused", message: UPDATE_ENGINE_TEXT })
  })

  it("keeps waiting while the engine is not ready or answers something unexpected", () => {
    expect(probeOutcome(503, undefined)).toEqual({ kind: "unavailable" })
    expect(probeOutcome(200, { product: "other" })).toEqual({ kind: "unavailable" })
  })
})

describe("probeEngine", () => {
  it("asks getSystemVersion with the client handshake and no workspace", async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = []
    const outcome = await probeEngine(
      { baseUrl: "http://127.0.0.1:4096/", authHeader: "Basic abc" },
      async (url, headers) => {
        seen.push({ url, headers })
        const { status, body } = answerOf("stable")
        return { status, json: async () => body }
      },
    )
    expect(outcome.kind).toBe("ready")
    expect(operationOf("GET", new URL(seen[0].url).pathname)).toBe("getSystemVersion")
    expect(seen[0].headers["x-ellmgate-client"]).toMatch(/^vscode\/[A-Za-z0-9.+-]+; api=1; rev=1$/)
    expect(seen[0].headers.Authorization).toBe("Basic abc")
    expect(seen[0].headers["x-ellmgate-workspace"]).toBeUndefined()
  })

  it("treats a connection failure as not ready yet", async () => {
    const outcome = await probeEngine({ baseUrl: "http://127.0.0.1:1", authHeader: undefined }, async () => {
      throw new Error("refused")
    })
    expect(outcome).toEqual({ kind: "unavailable" })
  })
})
