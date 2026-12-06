import { describe, expect, it } from "bun:test"
import { executeTool, type HttpExecutor } from "./execute"
import { parseManifest, isHttpTool, type HttpTool } from "./schema"
import type { RenderedRequest } from "./request"
import type { UpstreamResponse } from "./response"

function toolWith(request: Record<string, unknown>, input?: Record<string, unknown>): HttpTool {
  const parsed = parseManifest({
    apiVersion: "ellmgate.plugin/v1",
    name: "acme",
    description: "Acme",
    config: { base_url: "https://api.acme.test" },
    tools: [{ name: "x", description: "x", input, request: { url: "{{config.base_url}}/x", ...request } }],
  })
  if (!parsed.ok) throw new Error(parsed.errors.join("; "))
  const tool = parsed.manifest!.tools[0]!
  if (!isHttpTool(tool)) throw new Error("not http")
  return tool as HttpTool
}

function scripted(replies: Array<UpstreamResponse | Error>) {
  const seen: RenderedRequest[] = []
  const executor: HttpExecutor = async (request) => {
    seen.push(request)
    const reply = replies[Math.min(seen.length - 1, replies.length - 1)]!
    if (reply instanceof Error) throw reply
    return reply
  }
  return { seen, executor }
}

const options = (executor: HttpExecutor) => ({
  allowedHosts: ["api.acme.test"],
  config: { base_url: "https://api.acme.test" },
  executor,
})

const unavailable: UpstreamResponse = { status: 503, headers: {}, body: {} }
const ok: UpstreamResponse = { status: 200, headers: {}, body: {} }

describe("declarative retry", () => {
  it("never retries a POST whose manifest declares no idempotency header", async () => {
    const { seen, executor } = scripted([unavailable, ok])
    const result = await executeTool(toolWith({ method: "POST", retry: { attempts: 3 } }), {}, options(executor))
    expect(result.ok).toBe(false)
    expect(seen).toHaveLength(1)
  })

  it("never retries a PATCH after a transport error without an idempotency header", async () => {
    const { seen, executor } = scripted([new Error("reset"), ok])
    const result = await executeTool(toolWith({ method: "PATCH", retry: { attempts: 3 } }), {}, options(executor))
    expect(result.ok).toBe(false)
    expect(result.output).toContain("reset")
    expect(seen).toHaveLength(1)
  })

  it("retries a POST with a declared idempotency header and sends the same key on every attempt", async () => {
    const { seen, executor } = scripted([unavailable, ok])
    const tool = toolWith({ method: "POST", retry: { attempts: 3, idempotencyHeader: "Idempotency-Key" } })
    const result = await executeTool(tool, {}, options(executor))
    expect(result.ok).toBe(true)
    expect(seen).toHaveLength(2)
    const first = seen[0]!.headers["Idempotency-Key"]
    expect(first).toMatch(/^[0-9a-f-]{36}$/)
    expect(seen[1]!.headers["Idempotency-Key"]).toBe(first)
  })

  it("uses a fresh idempotency key for each tool call", async () => {
    const { seen, executor } = scripted([ok])
    const tool = toolWith({ method: "POST", retry: { attempts: 2, idempotencyHeader: "Idempotency-Key" } })
    await executeTool(tool, {}, options(executor))
    await executeTool(tool, {}, options(executor))
    expect(seen[0]!.headers["Idempotency-Key"]).not.toBe(seen[1]!.headers["Idempotency-Key"])
  })

  it("keeps an idempotency key the manifest templates itself", async () => {
    const { seen, executor } = scripted([unavailable, ok])
    const tool = toolWith(
      {
        method: "POST",
        headers: { "idempotency-key": "{{input.request_id}}" },
        retry: { attempts: 2, idempotencyHeader: "Idempotency-Key" },
      },
      { request_id: { type: "string", required: true } },
    )
    const result = await executeTool(tool, { request_id: "req-7" }, options(executor))
    expect(result.ok).toBe(true)
    expect(seen.map((request) => request.headers["idempotency-key"])).toEqual(["req-7", "req-7"])
    expect(seen[0]!.headers["Idempotency-Key"]).toBeUndefined()
  })

  it("retries an idempotent GET on 429 using Retry-After", async () => {
    const { seen, executor } = scripted([{ status: 429, headers: { "retry-after": "0" }, body: {} }, ok])
    const result = await executeTool(toolWith({ method: "GET", retry: { attempts: 2 } }), {}, options(executor))
    expect(result.ok).toBe(true)
    expect(seen).toHaveLength(2)
  })

  it("waits at most one hour for a longer Retry-After and then retries", async () => {
    const { seen, executor } = scripted([{ status: 429, headers: { "Retry-After": "86400" }, body: {} }, ok])
    const waits: number[] = []
    const wait = async (ms: number) => {
      waits.push(ms)
    }
    const result = await executeTool(
      toolWith({ method: "GET", retry: { attempts: 3 } }),
      {},
      {
        ...options(executor),
        wait,
      },
    )
    expect(result.ok).toBe(true)
    expect(seen).toHaveLength(2)
    expect(waits).toEqual([3_600_000])
  })

  it("retries a PUT after a transport error", async () => {
    const { seen, executor } = scripted([new Error("reset"), ok])
    const result = await executeTool(toolWith({ method: "PUT", retry: { attempts: 2 } }), {}, options(executor))
    expect(result.ok).toBe(true)
    expect(seen).toHaveLength(2)
  })
})

describe("retry policy schema", () => {
  const manifest = (retry: unknown) => ({
    apiVersion: "ellmgate.plugin/v1",
    name: "acme",
    description: "Acme",
    tools: [{ name: "x", description: "x", request: { method: "POST", url: "https://api.acme.test/x", retry } }],
  })

  it("accepts an HTTP token as the idempotency header", () => {
    expect(parseManifest(manifest({ attempts: 2, idempotencyHeader: "X-Request-Key" })).ok).toBe(true)
  })

  it("rejects an idempotency header that is not an HTTP token", () => {
    expect(parseManifest(manifest({ attempts: 2, idempotencyHeader: "Bad Header" })).ok).toBe(false)
    expect(parseManifest(manifest({ attempts: 2, idempotencyHeader: "x\r\ny" })).ok).toBe(false)
    expect(parseManifest(manifest({ attempts: 2, idempotencyHeader: "" })).ok).toBe(false)
  })

  it("rejects an idempotency header that collides with credentials or framing", () => {
    for (const name of ["Authorization", "host", "Content-Length", "Content-Type", "Cookie"]) {
      expect(parseManifest(manifest({ attempts: 2, idempotencyHeader: name })).ok).toBe(false)
    }
  })
})
