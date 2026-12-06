import { describe, expect, it } from "bun:test"
import { checkHost } from "./host-guard"
import { executeTool, type HttpExecutor } from "./execute"
import { parseManifest, isHttpTool, type HttpTool, type TransformTool } from "./schema"

function httpToolFrom(manifest: unknown, name: string): HttpTool {
  const parsed = parseManifest(manifest)
  if (!parsed.ok) throw new Error(parsed.errors.join("; "))
  const tool = parsed.manifest!.tools.find((t) => t.name === name)!
  if (!isHttpTool(tool)) throw new Error("not http")
  return tool as HttpTool
}

const acme = (tools: unknown[]) => ({
  apiVersion: "ellmgate.plugin/v1",
  name: "acme",
  description: "Acme",
  config: { base_url: "https://api.acme.test" },
  tools,
})

describe("checkHost", () => {
  it("allows an allowlisted host", () => {
    expect(checkHost("https://api.acme.test/x", ["api.acme.test"]).allowed).toBe(true)
  })
  it("supports wildcard suffixes", () => {
    expect(checkHost("https://api.acme.test/x", ["*.acme.test"]).allowed).toBe(true)
  })
  it("rejects a host not on the allowlist", () => {
    const r = checkHost("https://evil.test/x", ["api.acme.test"])
    expect(r.allowed).toBe(false)
    expect(r.reason).toContain("allowlist")
  })
  it("rejects loopback and private addresses even if allowlisted", () => {
    expect(checkHost("http://localhost/x", ["localhost"]).allowed).toBe(false)
    expect(checkHost("http://127.0.0.1/x", ["127.0.0.1"]).allowed).toBe(false)
    expect(checkHost("http://169.254.169.254/latest", ["169.254.169.254"]).allowed).toBe(false)
    expect(checkHost("http://10.0.0.5/x", ["10.0.0.5"]).allowed).toBe(false)
  })
  it("rejects non-http schemes", () => {
    expect(checkHost("file:///etc/passwd", ["*"]).allowed).toBe(false)
  })
})

describe("executeTool", () => {
  const options = (executor: HttpExecutor) => ({
    allowedHosts: ["api.acme.test"],
    config: { base_url: "https://api.acme.test" },
    secrets: { token: "s3cr3t" },
    executor,
  })

  it("executes a single request and maps the response", async () => {
    let seen: any
    const executor: HttpExecutor = async (req) => {
      seen = req
      return { status: 201, headers: {}, body: { id: "T-9" } }
    }
    const tool = httpToolFrom(
      acme([
        {
          name: "create",
          description: "Create",
          input: { title: { type: "string", required: true } },
          request: {
            method: "POST",
            url: "{{config.base_url}}/tickets",
            headers: { Authorization: "Bearer {{secrets.token}}" },
            body: { title: "{{input.title}}" },
          },
          response: { whenOk: "Created {{response.body.id}}" },
        },
      ]),
      "create",
    )
    const result = await executeTool(tool, { title: "Down" }, options(executor))
    expect(result.ok).toBe(true)
    expect(result.output).toBe("Created T-9")
    expect(seen.headers.Authorization).toBe("Bearer s3cr3t")
    expect(JSON.parse(seen.body)).toEqual({ title: "Down" })
  })

  it("returns validation errors without calling the executor", async () => {
    let called = false
    const executor: HttpExecutor = async () => {
      called = true
      return { status: 200, headers: {}, body: {} }
    }
    const tool = httpToolFrom(
      acme([
        {
          name: "create",
          description: "Create",
          input: { title: { type: "string", required: true } },
          request: { method: "POST", url: "{{config.base_url}}/x", body: {} },
        },
      ]),
      "create",
    )
    const result = await executeTool(tool, {}, options(executor))
    expect(result.ok).toBe(false)
    expect(result.output).toContain("Invalid arguments")
    expect(called).toBe(false)
  })

  it("blocks a request to a non-allowlisted host", async () => {
    const executor: HttpExecutor = async () => ({ status: 200, headers: {}, body: {} })
    const tool = httpToolFrom(
      acme([{ name: "x", description: "x", request: { method: "GET", url: "https://evil.test/x" } }]),
      "x",
    )
    const result = await executeTool(tool, {}, options(executor))
    expect(result.ok).toBe(false)
    expect(result.output).toContain("blocked")
  })

  it("threads step responses into later steps", async () => {
    const calls: string[] = []
    const executor: HttpExecutor = async (req) => {
      calls.push(req.url)
      if (req.url.includes("/users")) return { status: 200, headers: {}, body: { id: "U-1", name: "Ada" } }
      return { status: 200, headers: {}, body: { ok: true } }
    }
    const tool = httpToolFrom(
      acme([
        {
          name: "assign",
          description: "Assign",
          input: { ticket_id: { type: "string", required: true }, email: { type: "string", required: true } },
          steps: [
            {
              id: "lookup",
              request: { method: "GET", url: "{{config.base_url}}/users", query: { email: "{{input.email}}" } },
            },
            {
              id: "assign",
              request: {
                method: "POST",
                url: "{{config.base_url}}/tickets/{{input.ticket_id}}/assign",
                body: { assignee_id: "{{steps.lookup.body.id}}" },
              },
            },
          ],
          response: { whenOk: "Assigned to {{steps.lookup.body.name}}" },
        },
      ]),
      "assign",
    )
    const result = await executeTool(tool, { ticket_id: "T-1", email: "ada@x.test" }, options(executor))
    expect(result.ok).toBe(true)
    expect(result.output).toBe("Assigned to Ada")
    expect(calls[0]).toContain("/users?email=ada%40x.test")
    expect(calls[1]).toContain("/tickets/T-1/assign")
  })

  it("stops a multi-step tool on a failing step and maps the error", async () => {
    const executor: HttpExecutor = async (req) => {
      if (req.url.includes("/users")) return { status: 404, headers: {}, body: { message: "no user" } }
      return { status: 200, headers: {}, body: {} }
    }
    const tool = httpToolFrom(
      acme([
        {
          name: "assign",
          description: "Assign",
          input: { email: { type: "string", required: true } },
          steps: [
            {
              id: "lookup",
              request: { method: "GET", url: "{{config.base_url}}/users", query: { email: "{{input.email}}" } },
            },
            { id: "assign", request: { method: "POST", url: "{{config.base_url}}/assign", body: {} } },
          ],
          response: { whenError: "Lookup failed: {{response.body.message}}" },
        },
      ]),
      "assign",
    )
    const result = await executeTool(tool, { email: "x@y.test" }, options(executor))
    expect(result.ok).toBe(false)
    expect(result.output).toBe("Lookup failed: no user")
  })

  it("runs a transform tool with no network call", async () => {
    let called = false
    const executor: HttpExecutor = async () => {
      called = true
      return { status: 200, headers: {}, body: {} }
    }
    const parsed = parseManifest(
      acme([
        {
          name: "shout",
          description: "Shout",
          input: { t: { type: "string" } },
          transform: { output: "{{input.t | upper}}" },
        },
      ]),
    )
    const tool = parsed.manifest!.tools.find((t) => t.name === "shout")! as TransformTool
    const result = await executeTool(tool, { t: "hi" }, options(executor))
    expect(result.ok).toBe(true)
    expect(result.output).toBe("HI")
    expect(called).toBe(false)
  })

  it("retries on 5xx and succeeds", async () => {
    let n = 0
    const executor: HttpExecutor = async () => {
      n++
      return n < 2 ? { status: 503, headers: {}, body: {} } : { status: 200, headers: {}, body: { ok: true } }
    }
    const tool = httpToolFrom(
      acme([
        {
          name: "x",
          description: "x",
          request: { method: "GET", url: "{{config.base_url}}/x", retry: { attempts: 3 } },
          response: { whenOk: "ok" },
        },
      ]),
      "x",
    )
    const result = await executeTool(tool, {}, options(executor))
    expect(result.ok).toBe(true)
    expect(n).toBe(2)
  })
})
