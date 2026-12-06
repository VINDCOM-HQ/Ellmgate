import { describe, expect, it } from "bun:test"
import type { EngineFetch } from "../enterprise/enrollment-core"
import type { AgentConnection } from "./agent-server"
import { startupProblem } from "./startup-problem"
import enrolled from "../../../../packages/sdk/contract/v1/exchanges/getDeviceEnrollment.enrolled.json"

const connection: AgentConnection = { baseUrl: "http://127.0.0.1:4096", authHeader: undefined, directory: "/work" }

function streamOf(value: unknown): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes)
      controller.close()
    },
  })
}

function recording(status: number, body: unknown): { readonly fetch: EngineFetch; readonly urls: string[] } {
  const urls: string[] = []
  return {
    urls,
    fetch: async (url) => {
      urls.push(url)
      return { status, body: streamOf(body) }
    },
  }
}

describe("startupProblem", () => {
  it("reports the engine's own start failure before any settings code", async () => {
    const engine = recording(200, enrolled.response.body)
    const problem = await startupProblem({
      failure: "engine_unreachable",
      engineFailure: "The Ellmgate engine stopped while starting (exit code 1).",
      connection: async () => connection,
      request: engine.fetch,
    })
    expect(problem).toEqual({ kind: "engine", reason: "The Ellmgate engine stopped while starting (exit code 1)." })
    expect(engine.urls).toEqual([])
  })

  it("adds the enrolment state and console for an enrolment refusal", async () => {
    const engine = recording(200, enrolled.response.body)
    const problem = await startupProblem({
      failure: "enrolled_device_required",
      engineFailure: undefined,
      connection: async () => connection,
      request: engine.fetch,
    })
    expect(problem).toEqual({
      kind: "settings",
      code: "enrolled_device_required",
      enrolment: {
        state: "enrolled",
        consoleUrl: "https://console.example.internal",
        consoleHost: "console.example.internal",
      },
    })
    expect(engine.urls).toEqual(["http://127.0.0.1:4096/api/v1/device-enrollment"])
  })

  it("keeps the bare code when the enrolment status cannot be read", async () => {
    const engine = recording(500, { error: { code: "internal_error", message: "x", status: 500 } })
    const problem = await startupProblem({
      failure: "sign_in_settings_unverified",
      engineFailure: undefined,
      connection: async () => connection,
      request: engine.fetch,
    })
    expect(problem).toEqual({ kind: "settings", code: "sign_in_settings_unverified" })
  })

  it("gives up on an enrolment status the engine never sends, so the gate still settles", async () => {
    const hanging: EngineFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new Error("aborted")))
      })
    const problem = await startupProblem({
      failure: "enrolled_device_required",
      engineFailure: undefined,
      connection: async () => connection,
      request: hanging,
      timeoutMs: 20,
    })
    expect(problem).toEqual({ kind: "settings", code: "enrolled_device_required" })
  })

  it("does not ask the engine about enrolment for an unreachable console", async () => {
    const engine = recording(200, enrolled.response.body)
    const problem = await startupProblem({
      failure: "console_unavailable",
      engineFailure: undefined,
      connection: async () => connection,
      request: engine.fetch,
    })
    expect(problem).toEqual({ kind: "settings", code: "console_unavailable" })
    expect(engine.urls).toEqual([])
  })
})
