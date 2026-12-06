import { describe, expect, it } from "bun:test"
import { compileInputSchema, validateArgs } from "./input-schema"
import { buildRequest } from "./request"
import { mapResponse } from "./response"
import type { InputParam, HttpRequest } from "./schema"

describe("compileInputSchema", () => {
  it("produces JSON Schema with required and enums", () => {
    const input: Record<string, InputParam> = {
      title: { type: "string", required: true, description: "the title" },
      priority: { type: "string", enum: ["low", "high"], default: "low" },
      count: { type: "integer" },
    }
    const schema = compileInputSchema(input)
    expect(schema.type).toBe("object")
    expect(schema.required).toEqual(["title"])
    expect(schema.properties.priority!.enum).toEqual(["low", "high"])
    expect(schema.properties.count!.type).toBe("integer")
    expect(schema.additionalProperties).toBe(false)
  })
})

describe("validateArgs", () => {
  const input: Record<string, InputParam> = {
    title: { type: "string", required: true },
    priority: { type: "string", enum: ["low", "high"], default: "low" },
    count: { type: "integer" },
    active: { type: "boolean" },
  }

  it("applies defaults and coerces types", () => {
    const r = validateArgs(input, { title: "hi", count: "3", active: "true" })
    expect(r.ok).toBe(true)
    expect(r.values).toEqual({ title: "hi", priority: "low", count: 3, active: true })
  })

  it("rejects missing required", () => {
    const r = validateArgs(input, {})
    expect(r.ok).toBe(false)
    expect(r.errors.join(" ")).toContain("missing required")
  })

  it("rejects enum violations", () => {
    const r = validateArgs(input, { title: "x", priority: "urgent" })
    expect(r.ok).toBe(false)
    expect(r.errors.join(" ")).toContain("one of")
  })

  it("rejects non-integer for integer type", () => {
    const r = validateArgs(input, { title: "x", count: "3.5" })
    expect(r.ok).toBe(false)
  })

  it("rejects unexpected arguments", () => {
    const r = validateArgs(input, { title: "x", extra: "y" })
    expect(r.ok).toBe(false)
    expect(r.errors.join(" ")).toContain("unexpected argument")
  })
})

describe("buildRequest", () => {
  const context = {
    input: { title: "Server down", priority: "high" },
    config: { base_url: "https://api.acme.test" },
    secrets: { acme_token: "s3cr3t" },
  }

  it("renders url, headers, and json body with typed values", () => {
    const request: HttpRequest = {
      method: "POST",
      url: "{{config.base_url}}/tickets",
      headers: { Authorization: "Bearer {{secrets.acme_token}}" },
      body: { title: "{{input.title}}", priority: "{{input.priority}}" },
    }
    const rendered = buildRequest(request, context)
    expect(rendered.method).toBe("POST")
    expect(rendered.url).toBe("https://api.acme.test/tickets")
    expect(rendered.headers.Authorization).toBe("Bearer s3cr3t")
    expect(rendered.headers["Content-Type"]).toBe("application/json")
    expect(JSON.parse(rendered.body!)).toEqual({ title: "Server down", priority: "high" })
  })

  it("appends and encodes query parameters", () => {
    const request: HttpRequest = {
      method: "GET",
      url: "{{config.base_url}}/search",
      query: { q: "{{input.title}}" },
    }
    const rendered = buildRequest(request, context)
    expect(rendered.url).toBe("https://api.acme.test/search?q=Server%20down")
    expect(rendered.body).toBeUndefined()
  })

  it("applies bearer auth sugar", () => {
    const request: HttpRequest = {
      method: "GET",
      url: "{{config.base_url}}/me",
      auth: { scheme: "bearer", token: "{{secrets.acme_token}}" },
    }
    const rendered = buildRequest(request, context)
    expect(rendered.headers.Authorization).toBe("Bearer s3cr3t")
  })

  it("applies api_key auth in query", () => {
    const request: HttpRequest = {
      method: "GET",
      url: "{{config.base_url}}/me",
      auth: { scheme: "api_key", name: "api_key", value: "{{secrets.acme_token}}", in: "query" },
    }
    const rendered = buildRequest(request, context)
    expect(rendered.url).toBe("https://api.acme.test/me?api_key=s3cr3t")
  })
})

describe("mapResponse", () => {
  const context = { input: {}, config: {}, secrets: {} }

  it("renders whenOk on 2xx", () => {
    const out = mapResponse(
      { whenOk: "Created {{response.body.id}}" },
      { status: 201, headers: {}, body: { id: "T-1" } },
      context,
    )
    expect(out).toBe("Created T-1")
  })

  it("renders whenError on non-2xx", () => {
    const out = mapResponse(
      { whenError: "Failed: {{response.status}}" },
      { status: 500, headers: {}, body: { message: "boom" } },
      context,
    )
    expect(out).toBe("Failed: 500")
  })

  it("falls back to a safe default error", () => {
    const out = mapResponse(undefined, { status: 404, headers: {}, body: "not found" }, context)
    expect(out).toContain("status 404")
  })
})
