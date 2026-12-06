import { describe, expect, it } from "bun:test"
import { fakesOf } from "../fakes/env"
import { ControlCase } from "./schema"

const BASE = {
  id: "scratch.console.case",
  title: "t",
  control: "c",
  proves: ["x.c"],
  enforcedBy: "console",
  covers: ["packages/admin-console/**"],
  cells: { "*": {} },
}

const CALL = { method: "GET", path: "/api/v1/users" }

function issues(value: unknown): string[] {
  const parsed = ControlCase.Schema.safeParse(value)
  return parsed.success ? [] : parsed.error.issues.map((issue) => issue.message)
}

describe("console-api cases", () => {
  it("accepts a console-api case with steps and no request", () => {
    const parsed = ControlCase.Schema.parse({ ...BASE, surfaces: ["console-api"], steps: [CALL] })
    const step = parsed.steps[0]
    expect(step !== undefined && ControlCase.isConsoleStep(step) ? step.as : null).toBe("owner")
    expect(step !== undefined && ControlCase.isConsoleStep(step) ? step.auth : null).toBe("session")
    expect(parsed.request).toBeUndefined()
  })

  it("needs a console call on the console-api surface and refuses a stray chat request", () => {
    expect(issues({ ...BASE, surfaces: ["console-api"] })).toContain(
      "a console-api case needs at least one console call in steps",
    )
    expect(
      issues({
        ...BASE,
        surfaces: ["console-api"],
        steps: [CALL],
        request: { messages: [{ role: "user", content: "hi" }] },
      }),
    ).toContain("a console-api only case sends no chat request")
  })

  it("needs a request on a chat surface", () => {
    expect(issues({ ...BASE, surfaces: ["integration"] })).toContain(
      "a case on a chat surface needs a request or steps",
    )
  })

  it("refuses callers the case does not declare and reserved principal names", () => {
    expect(issues({ ...BASE, surfaces: ["console-api"], steps: [{ ...CALL, as: "viewer" }] })).toContain(
      "the case acts as viewer, which it does not declare",
    )
    expect(
      issues({ ...BASE, surfaces: ["console-api"], steps: [CALL], principals: { owner: { roles: [] } } }),
    ).toContain("owner is reserved for the harness")
    expect(
      issues({
        ...BASE,
        surfaces: ["console-api"],
        principals: { viewer: { roles: [{ name: "Viewer", permissions: { view_users: true } }] } },
        steps: [
          { ...CALL, as: "viewer", auth: "bearer" },
          { ...CALL, as: "anonymous", expectStatus: [401] },
        ],
      }),
    ).toEqual([])
  })

  it("checks a body check names exactly one matcher", () => {
    const step = (check: unknown) => ({ ...BASE, surfaces: ["console-api"], steps: [{ ...CALL, expectBody: [check] }] })
    expect(issues(step({ path: "data.0.id", exists: true }))).toEqual([])
    expect(issues(step({ path: "data", exists: true, length: 1 }))).toContain(
      "a body check states exactly one of equals, exists, includes, length, contains or lacks",
    )
    expect(issues(step({ path: "data..id", exists: true })).length).toBeGreaterThan(0)
  })

  it("parses refresh and wait steps and limits waits", () => {
    const parsed = ControlCase.Schema.parse({
      ...BASE,
      surfaces: ["console-api"],
      steps: [CALL, { refresh: "gateway" }, { waitMs: 1000, reason: "let the rate window roll over" }],
    })
    expect(parsed.steps).toHaveLength(3)
    expect(
      issues({ ...BASE, surfaces: ["console-api"], steps: [CALL, { waitMs: 120_000, reason: "far too long here" }] })
        .length,
    ).toBeGreaterThan(0)
  })

  it("requires every MCP server a request names to be scripted", () => {
    const request = { messages: [{ role: "user", content: "hi" }], mcpServers: ["lookup"] }
    expect(issues({ ...BASE, surfaces: ["webui"], request })).toContain(
      "the request names the fake MCP server lookup, which the mcp block does not script",
    )
    const scripted = { servers: { lookup: { tools: [{ name: "find" }] } } }
    expect(issues({ ...BASE, surfaces: ["webui"], request, mcp: scripted })).toEqual([])
    expect(fakesOf(ControlCase.Schema.parse({ ...BASE, surfaces: ["webui"], request, mcp: scripted }))).toEqual(["mcp"])
    expect(
      issues({ ...BASE, surfaces: ["console-api"], steps: [CALL], principals: { alice: {}, Alice: {} } }),
    ).toContain("Alice differs from another principal only by case")
  })

  it("still parses a case written before principals and steps existed", () => {
    const parsed = ControlCase.Schema.parse({ ...BASE, request: { messages: [{ role: "user", content: "hi" }] } })
    expect(parsed.surfaces).toEqual(["integration"])
    expect(parsed.request?.as).toBe("owner")
    expect(parsed.principals).toEqual({})
    expect(parsed.cells["*"]?.mcpCalls).toEqual([])
  })
})

describe("engine steps", () => {
  const ENGINE_CASE = { ...BASE, enforcedBy: "engine", surfaces: ["engine"] }

  it("accepts engine writes with a body, captured path segments, a query and an error code", () => {
    const parsed = ControlCase.Schema.parse({
      ...ENGINE_CASE,
      steps: [
        { engine: "POST", path: "/api/v1/sessions", body: {}, capture: [{ as: "sessionId", from: "data.id" }] },
        {
          engine: "POST",
          path: "/api/v1/sessions/{{capture:sessionId}}/exports",
          body: { previewId: "x" },
          expectStatus: [400],
          expectErrorCode: "invalid_request",
        },
        { engine: "GET", path: "/api/v1/memories?hall=general&limit=10" },
        { engine: "DELETE", path: "/api/v1/memories/mem_0123456789abcdef", expectStatus: [403] },
      ],
    })
    expect(parsed.steps).toHaveLength(4)
  })

  it("refuses a body on a read or delete, other methods and paths outside the engine API", () => {
    expect(issues({ ...ENGINE_CASE, steps: [{ engine: "GET", path: "/api/v1/tools", body: {} }] })).toContain(
      "an engine GET or DELETE step sends no body",
    )
    expect(issues({ ...ENGINE_CASE, steps: [{ engine: "HEAD", path: "/api/v1/tools" }] })).not.toEqual([])
    expect(issues({ ...ENGINE_CASE, steps: [{ engine: "GET", path: "/internal/v1/tools" }] })).not.toEqual([])
    expect(issues({ ...ENGINE_CASE, steps: [{ engine: "GET", path: "/api/v1/../secrets" }] })).not.toEqual([])
    expect(issues({ ...ENGINE_CASE, steps: [{ engine: "GET", path: "/api/v1/{{principal:a.id}}" }] })).not.toEqual([])
  })
})

describe("engine restart steps", () => {
  it("accepts an engine restart among the refresh steps and refuses an unknown target", () => {
    const parsed = ControlCase.Schema.parse({
      ...BASE,
      enforcedBy: "engine",
      surfaces: ["engine"],
      steps: [{ refresh: "engine-restart" }],
    })
    const step = parsed.steps[0]
    expect(step !== undefined && "refresh" in step ? step.refresh : null).toBe("engine-restart")
    expect(issues({ ...BASE, surfaces: ["engine"], steps: [{ refresh: "console" }] })).not.toEqual([])
  })
})

describe("console device route outage steps", () => {
  const outage = { consoleDeviceRoutes: "down", reason: "make the console unreachable for configuration" }

  it("accepts down and up with a reason on the engine surface alone", () => {
    const parsed = ControlCase.Schema.parse({
      ...BASE,
      enforcedBy: "engine",
      surfaces: ["engine"],
      steps: [outage, { consoleDeviceRoutes: "up", reason: "bring the console configuration routes back" }],
    })
    const [down, back] = parsed.steps
    expect(down !== undefined && ControlCase.isConsoleDeviceRoutesStep(down) ? down.consoleDeviceRoutes : null).toBe(
      "down",
    )
    expect(back !== undefined && ControlCase.isConsoleDeviceRoutesStep(back) ? back.consoleDeviceRoutes : null).toBe(
      "up",
    )
  })

  it("refuses another surface, an unknown state and a missing or short reason", () => {
    expect(issues({ ...BASE, surfaces: ["webui"], steps: [outage] })).toContain(
      "engine steps and an engine profile need the engine surface alone",
    )
    expect(issues({ ...BASE, surfaces: ["engine"], steps: [{ ...outage, consoleDeviceRoutes: "off" }] })).not.toEqual(
      [],
    )
    expect(issues({ ...BASE, surfaces: ["engine"], steps: [{ consoleDeviceRoutes: "down" }] })).not.toEqual([])
    expect(issues({ ...BASE, surfaces: ["engine"], steps: [{ ...outage, reason: "short" }] })).not.toEqual([])
  })
})

describe("recovery key rotation steps", () => {
  it("accepts a rotation with a reason and refuses any other action or a missing reason", () => {
    const parsed = ControlCase.Schema.parse({
      ...BASE,
      enforcedBy: "engine",
      surfaces: ["engine"],
      steps: [{ recoveryKey: "rotate", reason: "rotate the deployment recovery key offline" }],
    })
    const step = parsed.steps[0]
    expect(step !== undefined && ControlCase.isRecoveryKeyStep(step)).toBe(true)
    expect(ControlCase.RECOVERY_KID_CAPTURE).toBe("recoveryKid")
    expect(
      issues({ ...BASE, surfaces: ["engine"], steps: [{ recoveryKey: "generate", reason: "a long enough reason" }] }),
    ).not.toEqual([])
    expect(issues({ ...BASE, surfaces: ["engine"], steps: [{ recoveryKey: "rotate" }] })).not.toEqual([])
  })
})

describe("setup steps", () => {
  it("accepts a gateway refresh in the setup, so the gateway sees a setup change before the engine starts", () => {
    const parsed = ControlCase.Schema.parse({
      ...BASE,
      surfaces: ["console-api"],
      setup: [CALL, { refresh: "gateway" }],
      steps: [CALL],
    })
    expect(parsed.setup).toEqual([
      expect.objectContaining({ method: "GET", path: "/api/v1/users" }),
      { refresh: "gateway" },
    ])
  })

  it("refuses an engine refresh in the setup, which runs before the engine starts", () => {
    expect(issues({ ...BASE, surfaces: ["console-api"], setup: [{ refresh: "engine" }], steps: [CALL] })).not.toEqual(
      [],
    )
  })
})

describe("teardown steps", () => {
  it("accepts a gateway refresh in the teardown, so a restored session policy reaches the gateway before the next case", () => {
    const parsed = ControlCase.Schema.parse({
      ...BASE,
      surfaces: ["console-api"],
      teardown: [CALL, { refresh: "gateway" }],
      steps: [CALL],
    })
    expect(parsed.teardown).toEqual([
      expect.objectContaining({ method: "GET", path: "/api/v1/users" }),
      { refresh: "gateway" },
    ])
  })

  it("refuses an engine refresh in the teardown", () => {
    expect(
      issues({ ...BASE, surfaces: ["console-api"], teardown: [{ refresh: "engine" }], steps: [CALL] }),
    ).not.toEqual([])
  })
})
