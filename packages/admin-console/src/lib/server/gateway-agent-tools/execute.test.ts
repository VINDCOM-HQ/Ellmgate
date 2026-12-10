import { describe, it, expect, beforeEach, afterAll } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const fetchedUrls: string[] = []
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: string | URL | Request) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
  fetchedUrls.push(url)
  return new Response("unexpected outbound request", { status: 200, headers: { "content-type": "text/plain" } })
}) as typeof fetch

afterAll(() => {
  globalThis.fetch = realFetch
})

const { executeGatewayAgentTool, isGatewayToolFeatureEnabled } = await import("./execute")

const ctx = { tenantId: "a0000000-0000-1000-8000-000000000001", userDbId: "u", roleIds: [], departmentIds: [] }

beforeEach(() => {
  fetchedUrls.length = 0
})

async function captureRefusal(toolName: string, args: Record<string, unknown>): Promise<unknown> {
  try {
    await executeGatewayAgentTool(toolName, JSON.stringify(args), ctx)
  } catch (error) {
    return error
  }
  return undefined
}

describe("web tools are executed by the gateway, not the admin console", () => {
  it("refuses websearch with a client error naming the gateway", async () => {
    const error = await captureRefusal("websearch", { query: "axum", category: "it" })
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(400)
    expect((error as ApiError).details).toEqual({
      issues: [{ path: "toolName", message: "This tool is executed by the gateway and is not available here" }],
    })
  })

  it("refuses webfetch with a client error naming the gateway", async () => {
    const error = await captureRefusal("webfetch", { url: "https://docs.rs/axum", format: "text" })
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(400)
    expect((error as ApiError).details).toEqual({
      issues: [{ path: "toolName", message: "This tool is executed by the gateway and is not available here" }],
    })
  })

  it("never makes an outbound request for either web tool, so Exa is never contacted", async () => {
    await captureRefusal("websearch", { query: "axum" })
    await captureRefusal("webfetch", { url: "https://docs.rs/axum" })
    expect(fetchedUrls).toEqual([])
    expect(fetchedUrls.some((url) => url.includes("exa.ai"))).toBe(false)
  })

  it("keeps both web tools listed so clients can still offer them", () => {
    expect(isGatewayToolFeatureEnabled("websearch")).toBe(true)
    expect(isGatewayToolFeatureEnabled("webfetch")).toBe(true)
  })
})

describe("the retired Exa code search tool", () => {
  it("is no longer offered or executable", async () => {
    expect(isGatewayToolFeatureEnabled("codesearch")).toBe(false)
    await expect(executeGatewayAgentTool("codesearch", JSON.stringify({ query: "x" }), ctx)).rejects.toThrow(
      "Unknown gateway tool",
    )
  })
})

describe("the task tool is run by the gateway, not the admin console", () => {
  it("refuses task with a client error naming the gateway and makes no outbound request", async () => {
    const error = await captureRefusal("task", { description: "Review", subagent_type: "explore" })
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(400)
    expect((error as ApiError).details).toEqual({
      issues: [{ path: "toolName", message: "This tool is executed by the gateway and is not available here" }],
    })
    expect(fetchedUrls).toEqual([])
  })
})
