import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import path from "node:path"
import { connectEngine } from "./engine-client.js"
import { startEngine } from "./engine-process.js"

const fakeEngine = path.join(import.meta.dir, "test-fixtures", "fake-engine.ts")
const fakeCommand = [process.execPath, fakeEngine]
const opened: Array<{ stop(): void }> = []

const transportVariables = ["ELLMGATE_ENV", "NODE_ENV", "ELLMGATE_ENGINE_TLS_CERT_FILE", "ELLMGATE_ENGINE_TLS_KEY_FILE"] as const
const originalEnvironment = new Map(transportVariables.map((name) => [name, process.env[name]]))

beforeEach(() => {
  for (const name of transportVariables) delete process.env[name]
  process.env.ELLMGATE_ENV = "development"
})

afterEach(() => {
  for (const engine of opened.splice(0)) engine.stop()
  for (const [name, value] of originalEnvironment) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  delete process.env.FAKE_ENGINE_MODE
})

describe("startEngine", () => {
  it("launches the engine with serve arguments and resolves once it reports readiness", async () => {
    const engine = await startEngine({ command: fakeCommand, port: 0 })
    opened.push(engine)

    expect(engine.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
    expect(engine.password).toMatch(/^[0-9a-f]{48}$/)

    const response = await fetch(`${engine.url}/launch`, { headers: { authorization: engine.authorization } })
    expect(response.status).toBe(200)
    const body = (await response.json()) as { args: string[]; username: string }
    expect(body.args).toEqual(["serve", "--hostname", "127.0.0.1", "--port", "0"])
    expect(body.username).toBe(engine.username)
  })

  it.each([
    ["ELLMGATE_ENV", "production"],
    ["NODE_ENV", "production"],
    ["ELLMGATE_ENGINE_TLS_CERT_FILE", "configured-cert"],
    ["ELLMGATE_ENGINE_TLS_KEY_FILE", "configured-key"],
  ])("rejects plaintext readiness when %s requires TLS", async (name, value) => {
    process.env[name] = value
    await expect(startEngine({ command: fakeCommand })).rejects.toThrow("ellmgate engine must use HTTPS")
  })

  it("passes no configuration to the engine through the environment", async () => {
    const source = await Bun.file(path.join(import.meta.dir, "engine-process.ts")).text()
    expect(source).not.toContain("ELLMGATE_CONFIG")
  })

  it("protects the engine with a per-launch password", async () => {
    const engine = await startEngine({ command: fakeCommand, port: 0 })
    opened.push(engine)
    const response = await fetch(`${engine.url}/api/v1/system/health`)
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: { code: "unauthorized", message: "Unauthorized", status: 401 } })
  })

  it("generates a distinct password for every launch", async () => {
    const first = await startEngine({ command: fakeCommand, port: 0 })
    opened.push(first)
    const second = await startEngine({ command: fakeCommand, port: 0 })
    opened.push(second)
    expect(first.password).not.toBe(second.password)
  })

  it("rejects with the engine output when the engine exits during startup", async () => {
    process.env.FAKE_ENGINE_MODE = "exit"
    await expect(startEngine({ command: fakeCommand, port: 0 })).rejects.toThrow(
      /exited with code 3[\s\S]*engine refused to start/,
    )
  })

  it("rejects and stops the engine when readiness is not reported in time", async () => {
    process.env.FAKE_ENGINE_MODE = "silent"
    await expect(startEngine({ command: fakeCommand, port: 0, readyTimeoutMs: 300 })).rejects.toThrow(
      /did not report readiness within 300ms/,
    )
  })

  it("rejects when the engine binary cannot be started", async () => {
    await expect(startEngine({ command: [path.resolve("/no/such/ellmgate-engine-binary")], port: 0 })).rejects.toThrow(
      /could not start the ellmgate engine/,
    )
  })

  it("keeps draining engine output after readiness so a chatty engine never blocks", async () => {
    process.env.FAKE_ENGINE_MODE = "flood"
    const engine = await startEngine({ command: fakeCommand, port: 0 })
    opened.push(engine)
    for (const _ of [1, 2, 3]) {
      const response = await fetch(`${engine.url}/launch`, {
        headers: { authorization: engine.authorization },
        signal: AbortSignal.timeout(5000),
      })
      expect(response.status).toBe(200)
    }
  })

  it("stops the engine on stop()", async () => {
    const engine = await startEngine({ command: fakeCommand, port: 0 })
    engine.stop()
    await new Promise((resolve) => setTimeout(resolve, 500))
    await expect(fetch(engine.url, { signal: AbortSignal.timeout(2000) })).rejects.toThrow()
  })

  it("rejects when aborted before readiness", async () => {
    process.env.FAKE_ENGINE_MODE = "silent"
    const controller = new AbortController()
    const pending = startEngine({ command: fakeCommand, port: 0, signal: controller.signal })
    controller.abort()
    await expect(pending).rejects.toThrow(/aborted/)
  })
})

describe("connectEngine against a started engine", () => {
  it("authenticates to the engine it launched and speaks v1", async () => {
    const engine = await startEngine({ command: fakeCommand, port: 0 })
    opened.push(engine)
    const client = connectEngine({ baseUrl: engine.url, headers: { authorization: engine.authorization } })

    const result = await client.getSystemHealth()

    expect(result.response?.status).toBe(200)
    expect(result.response?.url).toBe(`${engine.url}/api/v1/system/health`)
    expect(result.data).toBeDefined()
  })
})
