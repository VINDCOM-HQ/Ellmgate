import { describe, expect, it } from "bun:test"
import { parseManifest, isHttpTool, isTransformTool } from "./schema"

const base = {
  apiVersion: "ellmgate.plugin/v1",
  name: "acme",
  description: "Acme integration",
}

describe("parseManifest", () => {
  it("accepts a minimal http tool", () => {
    const r = parseManifest({
      ...base,
      tools: [
        {
          name: "get_thing",
          description: "Get a thing",
          request: { method: "GET", url: "https://api.acme.test/thing" },
        },
      ],
    })
    expect(r.ok).toBe(true)
    expect(isHttpTool(r.manifest!.tools[0]!)).toBe(true)
  })

  it("accepts a transform tool", () => {
    const r = parseManifest({
      ...base,
      tools: [
        {
          name: "shout",
          description: "Uppercase the text",
          transform: { output: "{{ input.text | upper }}" },
        },
      ],
    })
    expect(r.ok).toBe(true)
    expect(isTransformTool(r.manifest!.tools[0]!)).toBe(true)
  })

  it("rejects a tool with both request and steps", () => {
    const r = parseManifest({
      ...base,
      tools: [
        {
          name: "bad",
          description: "bad",
          request: { method: "GET", url: "https://x.test" },
          steps: [{ id: "a", request: { method: "GET", url: "https://x.test" } }],
        },
      ],
    })
    expect(r.ok).toBe(false)
    expect(r.errors.join(" ")).toContain("exactly one")
  })

  it("rejects a tool with neither request nor steps", () => {
    const r = parseManifest({ ...base, tools: [{ name: "bad", description: "bad" }] })
    expect(r.ok).toBe(false)
  })

  it("rejects duplicate step ids", () => {
    const r = parseManifest({
      ...base,
      tools: [
        {
          name: "multi",
          description: "multi",
          steps: [
            { id: "a", request: { method: "GET", url: "https://x.test/1" } },
            { id: "a", request: { method: "GET", url: "https://x.test/2" } },
          ],
        },
      ],
    })
    expect(r.ok).toBe(false)
    expect(r.errors.join(" ")).toContain("duplicate step id")
  })

  it("rejects duplicate tool names", () => {
    const r = parseManifest({
      ...base,
      tools: [
        { name: "dup", description: "a", request: { method: "GET", url: "https://x.test/1" } },
        { name: "dup", description: "b", request: { method: "GET", url: "https://x.test/2" } },
      ],
    })
    expect(r.ok).toBe(false)
    expect(r.errors.join(" ")).toContain("duplicate tool name")
  })

  it("validates auth blocks", () => {
    const r = parseManifest({
      ...base,
      tools: [
        {
          name: "auth_tool",
          description: "auth",
          auth: { scheme: "api_key", name: "X-Key", value: "{{ secrets.k }}", in: "header" },
          request: { method: "GET", url: "https://x.test" },
        },
      ],
    })
    expect(r.ok).toBe(true)
  })

  it("rejects a bad tool name", () => {
    const r = parseManifest({
      ...base,
      tools: [{ name: "Bad-Name", description: "x", request: { method: "GET", url: "https://x.test" } }],
    })
    expect(r.ok).toBe(false)
  })

  it("names every manifest field in camelCase and refuses snake_case or unknown fields", () => {
    const tool = (extra: Record<string, unknown>) => ({
      name: "call",
      description: "Call",
      request: { method: "POST", url: "https://api.acme.test/x" },
      ...extra,
    })
    const good = parseManifest({
      ...base,
      tools: [
        tool({
          request: {
            method: "POST",
            url: "https://api.acme.test/x",
            timeoutMs: 500,
            retry: { attempts: 2, backoffMs: 100, idempotencyHeader: "Idempotency-Key" },
          },
          response: { whenOk: "ok", whenError: "failed" },
        }),
      ],
    })
    expect(good.ok).toBe(true)
    for (const bad of [
      tool({ request: { method: "GET", url: "https://api.acme.test/x", timeout_ms: 500 } }),
      tool({ request: { method: "GET", url: "https://api.acme.test/x", retry: { attempts: 2, backoff_ms: 1 } } }),
      tool({
        request: {
          method: "GET",
          url: "https://api.acme.test/x",
          retry: { attempts: 2, idempotency_header: "Idempotency-Key" },
        },
      }),
      tool({ response: { when_ok: "x" } }),
      tool({ extra: true }),
      { name: "shout", description: "Shout", transform: { output: "x", extra: 1 } },
      {
        name: "chain",
        description: "Chain",
        steps: [{ id: "a", request: { method: "GET", url: "https://a.test" }, name: "x" }],
      },
    ]) {
      expect(parseManifest({ ...base, tools: [bad] }).ok).toBe(false)
    }
    expect(parseManifest({ ...base, allowed_hosts: [], tools: [tool({})] }).ok).toBe(false)
    expect(parseManifest({ ...base, auth: { scheme: "bearer", token: "t", extra: 1 }, tools: [tool({})] }).ok).toBe(
      false,
    )
  })

  it("rejects the wrong apiVersion", () => {
    const r = parseManifest({ ...base, apiVersion: "v2", tools: [] })
    expect(r.ok).toBe(false)
  })

  it("rejects an unsupported method", () => {
    const r = parseManifest({
      ...base,
      tools: [{ name: "t", description: "x", request: { method: "TRACE", url: "https://x.test" } }],
    })
    expect(r.ok).toBe(false)
  })
})
