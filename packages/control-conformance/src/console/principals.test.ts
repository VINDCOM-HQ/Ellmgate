import { afterAll, afterEach, describe, expect, it } from "bun:test"
import { newScope, renderText } from "../case/render"
import { ControlCase } from "../case/schema"
import { redactForReport } from "../runner/assert"
import { ConsoleClient } from "../stack/console-client"
import { FakeConsole } from "./fake-console.test-fixture"
import { principalEmail, principalPassword, Principals } from "./principals"
import { ANONYMOUS_SOURCE, runSteps, type StepContext } from "./steps"

const TOKEN = "c".repeat(64)
const running: FakeConsole[] = []

afterEach(() => {
  for (const fake of running.splice(0)) fake.stop()
})

function fakeConsole(): FakeConsole {
  const fake = new FakeConsole().start()
  running.push(fake)
  return fake
}

it("posts Wiki extension operations and named licence actions to their respective handlers", async () => {
  const fake = fakeConsole()
  const client = new ConsoleClient(fake.url)
  await client.action("/wiki/policy", "createDepartment", {})
  await client.action("/wiki/operations/runtime", "setGraph", {})
  await client.action("/license", "activate", {})
  expect(fake.seen.map((request) => request.path)).toEqual([
    "/wiki/policy?op=createDepartment",
    "/wiki/operations/runtime?op=setGraph",
    "/license?/activate",
  ])
})

describe("principal credentials", () => {
  it("derives strong, distinct, repeatable passwords per case, name and stage", () => {
    const final = principalPassword(TOKEN, "case.a", "viewer", "final")
    expect(final).toBe(principalPassword(TOKEN, "case.a", "viewer", "final"))
    expect(final).not.toBe(principalPassword(TOKEN, "case.a", "viewer", "temporary"))
    expect(final).not.toBe(principalPassword(TOKEN, "case.b", "viewer", "final"))
    expect(final).not.toBe(principalPassword("d".repeat(64), "case.a", "viewer", "final"))
    expect(final.length).toBeGreaterThanOrEqual(12)
    expect(final).toMatch(/[A-Z]/)
    expect(final).toMatch(/[a-z]/)
    expect(final).toMatch(/[0-9]/)
    expect(final).toMatch(/[^A-Za-z0-9]/)
  })

  it("gives each run its own throwaway address", () => {
    expect(principalEmail("Viewer", "0a1b2c3d")).toBe("cc-viewer-0a1b2c3d@conformance.example.com")
  })
})

describe("Principals", () => {
  it("creates the user, role and department, sets the password through the challenge, and cleans up in reverse", async () => {
    const fake = fakeConsole()
    const owner = new ConsoleClient(fake.url)
    const scope = newScope({})
    const principals = new Principals(owner, fake.url, TOKEN, "case.a", scope)
    await principals.createAll({
      viewer: ControlCase.Principal.parse({
        roles: [{ name: "Viewer", permissions: { view_users: true } }],
        department: { name: "Finance" },
      }),
    })
    const created = fake.seen.map((item) => `${item.method} ${item.path}`)
    expect(created.slice(0, 7)).toEqual([
      "POST /api/v1/users",
      "POST /api/v1/roles",
      "POST /api/v1/departments",
      "PATCH /api/v1/users/users-1/departments",
      "POST /api/oidc/authorize-challenge",
      "POST /api/oidc/authorize-challenge",
      "POST /api/oidc/token",
    ])
    const role = JSON.parse(fake.seen[1]?.body ?? "{}")
    expect(role).toMatchObject({ applicability: "explicit_subjects", assignedUserIds: ["users-1"] })
    expect(renderText("{{principal:viewer.id}} {{principal:viewer.role0}}", scope)).toBe("users-1 roles-2")
    const password = renderText("{{principal:viewer.password}}", scope)
    expect(redactForReport(`leaked ${password}`, scope)).toBe("leaked <secret:principal:viewer.password>")
    const failures = await principals.cleanup()
    expect(failures).toEqual([])
    expect(fake.seen.slice(-3).map((item) => `${item.method} ${item.path}`)).toEqual([
      "POST /api/v1/departments/departments-3/archival",
      "DELETE /api/v1/roles/roles-2",
      "DELETE /api/v1/users/users-1",
    ])
  })
})

function context(fake: FakeConsole, principals: Principals | null, refreshes: string[]): StepContext {
  const scope = newScope({})
  return {
    owner: new ConsoleClient(fake.url),
    consoleUrl: fake.url,
    cell: "community",
    scope,
    principals,
    audit: async () => [],
    ownerAppToken: async () => "owner-app-token-0123456789",
    refresh: async (what) => {
      refreshes.push(what)
    },
    clock: async (ms) => {
      refreshes.push(`clock ${ms}`)
    },
    sleep: async (ms) => {
      refreshes.push(`wait ${ms}`)
    },
    engine: null,
    gateway: null,
    bot: null,
  }
}

function steps(...items: unknown[]): ControlCase.Step[] {
  return items.map((item) => ControlCase.Step.parse(item))
}

describe("runSteps", () => {
  it("calls as anonymous, as the owner's app token and as a session, and checks status and error codes", async () => {
    const fake = fakeConsole()
    const seen: string[] = []
    const ctx = context(fake, null, seen)
    await ctx.owner.signInWith("conformance.owner@example.com", "x")
    const failures = await runSteps(
      steps(
        {
          as: "anonymous",
          method: "GET",
          path: "/api/v1/protected",
          expectStatus: [401],
          expectErrorCode: "unauthorized",
        },
        {
          as: "owner",
          auth: "bearer",
          method: "GET",
          path: "/api/v1/protected",
          expectBody: [{ path: "data.via", equals: "bearer" }],
        },
        {
          method: "GET",
          path: "/api/v1/protected",
          csrf: false,
          expectStatus: [403],
          expectErrorCode: "csrf_required",
        },
        { method: "GET", path: "/api/v1/protected", capture: [{ as: "via", from: "data.via" }] },
        { refresh: "gateway" },
        { waitMs: 5, reason: "a pause for the window" },
        { refresh: "engine", cells: ["enterprise"] },
      ),
      ctx,
    )
    expect(failures).toEqual([])
    expect(ctx.scope.captures.get("via")).toBe("session")
    expect(seen).toEqual(["gateway", "wait 5"])
  })

  it("reports a wrong status, a wrong error code and a failed body check with the caller", async () => {
    const fake = fakeConsole()
    const ctx = context(fake, null, [])
    const failures = await runSteps(
      steps(
        { as: "anonymous", method: "GET", path: "/api/v1/protected" },
        {
          as: "anonymous",
          method: "GET",
          path: "/api/v1/protected",
          expectStatus: [401],
          expectErrorCode: "forbidden",
        },
        {
          as: "owner",
          auth: "bearer",
          method: "GET",
          path: "/api/v1/protected",
          expectBody: [{ path: "data.via", equals: "session" }],
        },
      ),
      ctx,
    )
    expect(failures[0]).toStartWith("console GET /api/v1/protected as anonymous answered 401")
    expect(failures[1]).toBe(
      "console GET /api/v1/protected as anonymous gave error code unauthorized, expected forbidden",
    )
    expect(failures[2]).toBe(
      'console GET /api/v1/protected as owner (app token): body data.via is "bearer", expected "session"',
    )
  })

  it("acts as a declared principal through a console session and its app token", async () => {
    const fake = fakeConsole()
    const ctx = context(fake, null, [])
    const principals = new Principals(ctx.owner, fake.url, TOKEN, "case.b", ctx.scope)
    await principals.createAll({ viewer: ControlCase.Principal.parse({}) })
    const failures = await runSteps(
      steps(
        {
          as: "viewer",
          method: "GET",
          path: "/api/v1/protected",
          expectBody: [{ path: "data.via", equals: "session" }],
        },
        {
          as: "viewer",
          auth: "bearer",
          method: "GET",
          path: "/api/v1/protected",
          expectBody: [{ path: "data.via", equals: "bearer" }],
        },
      ),
      { ...ctx, principals },
    )
    expect(failures).toEqual([])
    const sessionSignIn = fake.seen.find((item) => item.path === "/api/v1/browser-sessions")
    expect(JSON.parse(sessionSignIn?.body ?? "{}").email).toMatch(/^cc-viewer-[0-9a-f]{8}@conformance\.example\.com$/)
  })
})

describe("polling and engine steps", () => {
  it("repeats a console call until its body check holds and sends allowlisted headers", async () => {
    const fake = fakeConsole()
    const seen: string[] = []
    const ctx = context(fake, null, seen)
    await ctx.owner.signInWith("conformance.owner@example.com", "x")
    const reads = { count: 0 }
    const engine = async () => {
      reads.count += 1
      return { status: 200, body: { data: [{ items: reads.count >= 3 ? [{ id: "cli.ollama.ollama" }] : [] }] } }
    }
    const failures = await runSteps(
      steps(
        {
          method: "GET",
          path: "/api/v1/protected",
          headers: { "Idempotency-Key": "fixed-key-1" },
          expectBody: [{ path: "data.via", equals: "session" }],
        },
        {
          engine: "GET",
          path: "/api/v1/system/device-reports",
          until: { timeoutMs: 5000, intervalMs: 100 },
          expectBody: [{ path: "data.0.items", contains: { id: "cli.ollama.ollama" } }],
          capture: [{ as: "itemId", from: "data.0.items.0.id" }],
        },
      ),
      { ...ctx, engine },
    )
    expect(failures).toEqual([])
    expect(reads.count).toBe(3)
    expect(ctx.scope.captures.get("itemId")).toBe("cli.ollama.ollama")
    expect(fake.seen.find((item) => item.path === "/api/v1/protected")?.headers.get("idempotency-key")).toBe(
      "fixed-key-1",
    )
    expect(seen).toEqual(["wait 100", "wait 100"])
  })

  it("fails with the last failure once the poll runs out of time", async () => {
    const fake = fakeConsole()
    const ctx = context(fake, null, [])
    const clock = { now: 0 }
    const failures = await runSteps(
      steps({
        engine: "GET",
        path: "/api/v1/system/device-reports",
        until: { timeoutMs: 300, intervalMs: 100 },
        expectBody: [{ path: "data", length: 1 }],
      }),
      {
        ...ctx,
        sleep: async (ms) => {
          clock.now += ms
        },
        engine: async () => ({ status: 200, body: { data: [] } }),
      },
    )
    expect(failures).toHaveLength(1)
    expect(failures[0]).toStartWith("did not hold within 300 ms: engine GET /api/v1/system/device-reports")
  })

  it("sends engine writes with a rendered path and body and checks the engine's error code", async () => {
    const fake = fakeConsole()
    const ctx = context(fake, null, [])
    const calls: { method: string; path: string; body: unknown }[] = []
    const failures = await runSteps(
      steps(
        {
          engine: "POST",
          path: "/api/v1/sessions",
          body: {},
          expectStatus: [201],
          capture: [{ as: "sessionId", from: "data.id" }],
        },
        {
          engine: "POST",
          path: "/api/v1/sessions/{{capture:sessionId}}/export-previews",
          body: { surface: "tui" },
          expectStatus: [403],
          expectErrorCode: "session_exports_disabled",
        },
        { engine: "DELETE", path: "/api/v1/memories/mem_0123456789abcdef", expectStatus: [204] },
      ),
      {
        ...ctx,
        engine: async (call) => {
          calls.push({ method: call.method, path: call.path, body: call.body })
          if (call.path === "/api/v1/sessions") return { status: 201, body: { data: { id: "sn_01" } } }
          if (call.method === "DELETE") return { status: 204, body: null }
          return { status: 403, body: { error: { code: "session_exports_disabled", message: "off" } } }
        },
      },
    )
    expect(failures).toEqual([])
    expect(calls).toEqual([
      { method: "POST", path: "/api/v1/sessions", body: {} },
      { method: "POST", path: "/api/v1/sessions/sn_01/export-previews", body: { surface: "tui" } },
      { method: "DELETE", path: "/api/v1/memories/mem_0123456789abcdef", body: undefined },
    ])
    const wrong = await runSteps(
      steps({
        engine: "POST",
        path: "/api/v1/sessions/sn_01/exports",
        body: {},
        expectStatus: [400],
        expectErrorCode: "invalid_request",
      }),
      { ...ctx, engine: async () => ({ status: 400, body: { error: { code: "bundle_too_large" } } }) },
    )
    expect(wrong).toEqual([
      "engine POST /api/v1/sessions/sn_01/exports gave error code bundle_too_large, expected invalid_request",
    ])
  })

  it("checks an engine profile file for the rendered text it must and must not hold", async () => {
    const fake = fakeConsole()
    const ctx = context(fake, null, [])
    ctx.scope.captures.set("pluginName", "conformance-secret")
    const files: Record<string, string> = {
      "managed/ellmgate.json": '{"name":"conformance-secret","secretsStored":true}',
    }
    const engineFile = async (path: string) => files[path] ?? null
    expect(
      await runSteps(
        steps({
          engineFile: "managed/ellmgate.json",
          includes: ["{{capture:pluginName}}", "secretsStored"],
          excludes: ["sk-live"],
        }),
        { ...ctx, engineFile },
      ),
    ).toEqual([])
    expect(
      await runSteps(
        steps(
          { engineFile: "managed/ellmgate.json", excludes: ["secretsStored"] },
          { engineFile: "managed/none.json" },
        ),
        {
          ...ctx,
          engineFile,
        },
      ),
    ).toEqual([
      'engine file managed/ellmgate.json includes "secretsStored"',
      "engine file managed/none.json does not exist",
    ])
  })

  it("deactivates the licence through the run's licence hook and stops when the run cannot", async () => {
    const fake = fakeConsole()
    const ctx = context(fake, null, [])
    const calls = { count: 0 }
    const step = { licence: "deactivate", reason: "prove an unlicensed deployment refuses" }
    const done = await runSteps(steps(step, { waitMs: 5, reason: "after the licence change" }), {
      ...ctx,
      sleep: async () => {},
      deactivateLicence: async () => {
        calls.count += 1
      },
    })
    expect(done).toEqual([])
    expect(calls.count).toBe(1)
    const refused = await runSteps(steps(step), { ...ctx, deactivateLicence: null })
    expect(refused).toEqual(["licence deactivate: this run cannot change the licence"])
  })

  it("switches to the Community licence through the run's licence hook and stops when the run cannot", async () => {
    const fake = fakeConsole()
    const ctx = context(fake, null, [])
    const calls = { community: 0, deactivate: 0 }
    const step = { licence: "community", reason: "prove a Community licence turns the control off" }
    const done = await runSteps(steps(step), {
      ...ctx,
      deactivateLicence: async () => {
        calls.deactivate += 1
      },
      communityLicence: async () => {
        calls.community += 1
      },
    })
    expect(done).toEqual([])
    expect(calls).toEqual({ community: 1, deactivate: 0 })
    const refused = await runSteps(steps(step, { waitMs: 5, reason: "after the licence change" }), {
      ...ctx,
      communityLicence: null,
    })
    expect(refused).toEqual(["licence community: this run cannot change the licence"])
  })

  it("refuses headers off the allowlist and engine steps without the engine surface", () => {
    expect(
      ControlCase.ConsoleStep.safeParse({ method: "GET", path: "/api/v1/users", headers: { Authorization: "x" } })
        .success,
    ).toBe(false)
    const parsed = ControlCase.Schema.safeParse({
      id: "scratch.engine.case",
      title: "t",
      control: "c",
      proves: ["x.c"],
      enforcedBy: "engine",
      surfaces: ["engine", "webui"],
      covers: ["x/**"],
      steps: [{ engine: "GET", path: "/api/v1/system/device-reports" }],
      cells: { "*": {} },
    })
    expect(parsed.success ? [] : parsed.error.issues.map((issue) => issue.message)).toContain(
      "engine steps and an engine profile need the engine surface alone",
    )
  })
})

describe("response headers and the clock in steps", () => {
  it("checks a console step's response headers", async () => {
    const fake = fakeConsole()
    const failures = await runSteps(
      steps({
        method: "GET",
        path: "/api/v1/missing",
        expectStatus: [404],
        expectHeaders: [
          { name: "X-Ellmgate-Error-Code", equals: "not_found" },
          { name: "content-type", includes: "xml" },
          { name: "x-ellmgate-budget-warning", absent: true },
        ],
      }),
      context(fake, null, []),
    )
    expect(failures).toEqual([
      'console GET /api/v1/missing: header content-type is "application/json;charset=utf-8", expected it to include "xml"',
    ])
  })

  it("moves the stack clock by the step's duration and stops at a clock that cannot move", async () => {
    const fake = fakeConsole()
    const seen: string[] = []
    const ctx = context(fake, null, seen)
    expect(
      await runSteps(steps({ clock: { advance: "PT2H" }, reason: "let the key expire for this case" }), ctx),
    ).toEqual([])
    expect(seen).toEqual(["clock 7200000"])
    const failures = await runSteps(
      steps(
        { clock: { advance: "P1D" }, reason: "let the retention window pass" },
        { waitMs: 5, reason: "never reached after a failed clock" },
      ),
      {
        ...ctx,
        clock: async () => {
          throw new Error("the stack clock cannot move")
        },
      },
    )
    expect(failures).toEqual(["clock P1D: the stack clock cannot move"])
    expect(seen).toEqual(["clock 7200000"])
  })
})

describe("anonymous callers", () => {
  it("call from their own loopback address, so their sign-in attempts never spend the owner's address limit", () => {
    expect(ANONYMOUS_SOURCE).toMatch(/^127\.0\.0\.(\d+)$/)
    expect(ANONYMOUS_SOURCE).not.toBe("127.0.0.1")
  })
})

describe("keeping the owner signed in", () => {
  const fake = new FakeConsole().start()
  afterEach(() => {
    fake.seen.splice(0)
  })
  afterAll(() => {
    fake.stop()
  })

  it("reuses a session that still answers and signs in again only when there is none", async () => {
    const client = new ConsoleClient(fake.url)
    expect(await client.ensureSignedIn("x", "/api/v1/protected")).toBe(true)
    expect(fake.seen.filter((item) => item.path === "/api/v1/browser-sessions")).toHaveLength(1)
    expect(await client.ensureSignedIn("x", "/api/v1/protected")).toBe(true)
    expect(fake.seen.filter((item) => item.path === "/api/v1/browser-sessions")).toHaveLength(1)
  })
})

describe("console device route steps", () => {
  it("takes the device routes down and back through the stack and stops at a failure", async () => {
    const fake = fakeConsole()
    const seen: string[] = []
    const routes: string[] = []
    const ctx = {
      ...context(fake, null, seen),
      deviceRoutes: async (state: "down" | "up") => {
        routes.push(state)
      },
    }
    const failures = await runSteps(
      steps(
        { consoleDeviceRoutes: "down", reason: "make the console unreachable for configuration" },
        { refresh: "engine" },
        { consoleDeviceRoutes: "up", reason: "bring the console configuration routes back" },
      ),
      ctx,
    )
    expect(failures).toEqual([])
    expect(routes).toEqual(["down", "up"])
    expect(seen).toEqual(["engine"])
    const refused = await runSteps(
      steps(
        { consoleDeviceRoutes: "down", reason: "make the console unreachable for configuration" },
        { refresh: "engine" },
      ),
      context(fake, null, seen),
    )
    expect(refused).toEqual(["console device routes down: this stack cannot take the console device routes down"])
    expect(seen).toEqual(["engine"])
  })
})

describe("recovery key rotation steps", () => {
  it("captures the rotated recovery key id for later checks, and fails where the stack cannot rotate", async () => {
    const fake = fakeConsole()
    const seen: string[] = []
    const ctx = { ...context(fake, null, seen), rotateRecoveryKey: async () => "k1_Rr0AcqmKP3IJDfww" }
    const failures = await runSteps(
      steps({ recoveryKey: "rotate", reason: "rotate the deployment recovery key offline" }),
      ctx,
    )
    expect(failures).toEqual([])
    expect(ctx.scope.captures.get("recoveryKid")).toBe("k1_Rr0AcqmKP3IJDfww")
    expect(
      await runSteps(
        steps({ recoveryKey: "rotate", reason: "rotate the deployment recovery key offline" }),
        context(fake, null, seen),
      ),
    ).toEqual(["recovery key rotation: this stack cannot sign a recovery key rotation"])
  })
})
