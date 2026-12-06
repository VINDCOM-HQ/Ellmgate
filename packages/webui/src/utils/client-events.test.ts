import { describe, expect, it } from "bun:test"
import { ClientEventRoute, ClientEventsRequest } from "@vindcom/platform-core/gateway-api/schemas.gen"
import { ClientEvents } from "./client-events"
import { createClientEventsSenderWith } from "./client-events-sender"

type Harness = {
  readonly reporter: ClientEvents.Reporter
  readonly sent: ClientEventsRequest[]
  readonly runScheduled: () => Promise<void>
  readonly setNow: (ms: number) => void
  readonly setPath: (path: string) => void
  readonly scheduledCount: () => number
}

const START = Date.parse("2026-11-24T10:00:00Z")
const ALLOWED_KEYS = ["clientVersion", "code", "errorCode", "occurredAt", "requestId", "route"]

function harness(overrides: Partial<ClientEvents.Deps> = {}): Harness {
  let now = START
  let path = "/"
  let queue: Array<() => void> = []
  let scheduled = 0
  const reporter = ClientEvents.createReporter({
    now: () => now,
    pathname: () => path,
    clientVersion: "0.1.0",
    schedule: (run) => {
      scheduled += 1
      queue = [...queue, run]
    },
    ...overrides,
  })
  return {
    reporter,
    sent: [],
    runScheduled: async () => {
      const due = queue
      queue = []
      due.forEach((run) => run())
      await new Promise((resolve) => setTimeout(resolve, 0))
    },
    setNow: (ms) => {
      now = ms
    },
    setPath: (next) => {
      path = next
    },
    scheduledCount: () => scheduled,
  }
}

function recordingSender(sink: ClientEventsRequest[]): ClientEvents.Sender {
  return async (body) => {
    sink.push(ClientEventsRequest.parse(body))
  }
}

describe("route templates", () => {
  it("maps every Community WebUI route to its template and never carries an id", () => {
    expect(ClientEvents.routeTemplateOf("/")).toBe("/")
    expect(ClientEvents.routeTemplateOf("/login")).toBe("/login")
    expect(ClientEvents.routeTemplateOf("/login/")).toBe("/login")
    expect(ClientEvents.routeTemplateOf("/auth/callback")).toBe("/auth/callback")
    expect(ClientEvents.routeTemplateOf("/shared/0193a4f2-7c1e-7b3a-9d4e-5f6a7b8c9d0e")).toBe("/shared/:id")
    expect(ClientEvents.routeTemplateOf("/settings/ada@corp.example")).toBe("other")
    expect(ClientEvents.routeTemplateOf("/shared/a/b")).toBe("other")
  })

  it("maps a registered extension route to its template and never to the raw path", () => {
    expect(ClientEvents.routeTemplateOf("/reports/42", ["/reports/:id"])).toBe("/reports/:id")
    expect(ClientEvents.routeTemplateOf("/reports", ["/reports/:id"])).toBe("other")
    expect(ClientEvents.routeTemplateOf("/shared/x", ["/reports/:id"])).toBe("/shared/:id")
    expect(ClientEvents.routeTemplateOf("/reports/42")).toBe("other")
  })

  it("names an extension route that is not a route template as other", () => {
    for (const template of [
      "/Reports/:id",
      "/reports/42",
      "/reports/:id_1",
      "/reports?x=1",
      "/*",
      "https://x.example/",
    ]) {
      expect(ClientEvents.routeTemplateOf(template.startsWith("/") ? template : "/x", [template])).toBe("other")
    }
  })

  it("lists only the Community routes, the same ones the contract crate allows", async () => {
    const source = await Bun.file(new URL("../../../gateway-api-rs/src/client_events.rs", import.meta.url)).text()
    const declaration = source.match(/COMMUNITY_CLIENT_EVENT_ROUTES:\s*&\[&str\]\s*=\s*&\[([^\]]*)\]/)?.[1] ?? ""
    const crateRoutes = [...declaration.matchAll(/"([^"]*)"/g)].map((match) => match[1])
    expect([...ClientEvents.BASE_ROUTES]).toEqual(crateRoutes)
    for (const route of ClientEvents.BASE_ROUTES) expect(ClientEventRoute.safeParse(route).success).toBe(true)
  })

  it("accepts only route templates under the generated contract", () => {
    for (const route of ["/", "/login", "/shared/:id", "/reports/:reportId", "/team-reports", "other"]) {
      expect(ClientEventRoute.safeParse(route).success).toBe(true)
    }
    for (const route of [
      "/shared/0193a4f2-7c1e-7b3a-9d4e-5f6a7b8c9d0e",
      "/login?email=a@b.c",
      "/login/",
      "/sessions/42",
      "/Login",
      "/:page_slug",
      "",
      `/${"a".repeat(64)}`,
    ]) {
      expect(ClientEventRoute.safeParse(route).success).toBe(false)
    }
  })
})

describe("the client event reporter", () => {
  it("keeps events from before sign-in in memory, capped, and sends nothing", async () => {
    const h = harness()
    for (let index = 0; index < ClientEvents.MAX_BUFFERED + 5; index += 1) {
      h.reporter.record({ code: index === 0 ? "sign_in_failed_client" : "fetch_failed" })
    }
    await h.runScheduled()
    expect(h.reporter.pending()).toHaveLength(ClientEvents.MAX_BUFFERED)
    expect(h.reporter.pending()[0]?.code).toBe("sign_in_failed_client")
    expect(h.scheduledCount()).toBe(0)
  })

  it("flushes the buffered events after the next sign-in", async () => {
    const h = harness()
    h.setPath("/login")
    h.reporter.record({ code: "sign_in_failed_client", errorCode: "invalid_input" })
    h.reporter.attach(recordingSender(h.sent))
    expect(h.sent).toHaveLength(0)
    await h.runScheduled()
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0]?.events).toEqual([
      {
        code: "sign_in_failed_client",
        route: "/login",
        errorCode: "invalid_input",
        clientVersion: "0.1.0",
        occurredAt: "2026-11-24T10:00:00.000Z",
      },
    ])
    expect(h.reporter.pending()).toHaveLength(0)
  })

  it("batches events recorded while signed in into one delayed send", async () => {
    const h = harness()
    h.reporter.attach(recordingSender(h.sent))
    h.reporter.record({ code: "fetch_failed", errorCode: "network" })
    h.reporter.record({ code: "provider_refused", requestId: "0193A4F2-7C1E-7B3A-9D4E-5F6A7B8C9D0E" })
    expect(h.scheduledCount()).toBe(1)
    await h.runScheduled()
    expect(h.sent).toHaveLength(1)
    expect(h.sent[0]?.events.map((event) => event.code)).toEqual(["fetch_failed", "provider_refused"])
    expect(h.sent[0]?.events[1]?.requestId).toBe("0193a4f2-7c1e-7b3a-9d4e-5f6a7b8c9d0e")
  })

  it("cannot carry a sensitive field, free text or an id-bearing route", async () => {
    const h = harness()
    h.setPath("/shared/0193a4f2-7c1e-7b3a-9d4e-5f6a7b8c9d0e")
    const hostile = {
      code: "fetch_failed",
      errorCode: "Failed for ada@corp.example",
      requestId: "token=secret",
      message: "ada@corp.example",
      stack: "at secret.ts:1",
      url: "https://gateway.example/api?token=secret",
      password: "hunter2",
    } as const
    const report: ClientEvents.Report = hostile
    h.reporter.record(report)
    const [event] = h.reporter.pending()
    expect(event).toBeDefined()
    expect(Object.keys(event ?? {}).every((key) => ALLOWED_KEYS.includes(key))).toBe(true)
    expect(event?.errorCode).toBeUndefined()
    expect(event?.requestId).toBeUndefined()
    expect(event?.route).toBe("/shared/:id")
    const wire = JSON.stringify(h.reporter.pending())
    for (const leaked of ["ada", "secret", "hunter2", "token", "0193a4f2"]) expect(wire).not.toContain(leaked)
  })

  it("keeps the event but drops a request id that is not an RFC UUID", () => {
    const h = harness()
    h.reporter.record({ code: "provider_refused", requestId: "12345678-1234-0234-8234-123456789abc" })
    h.reporter.record({ code: "provider_refused", requestId: "zzzzzzzz-0000-7000-8000-000000000000" })
    expect(h.reporter.pending()).toHaveLength(2)
    expect(h.reporter.pending().every((event) => event.requestId === undefined)).toBe(true)
  })

  it("drops a code outside the closed set", () => {
    const h = harness()
    const report: ClientEvents.Report = JSON.parse('{"code":"anything_goes"}')
    h.reporter.record(report)
    expect(h.reporter.pending()).toHaveLength(0)
  })

  it("never throws, whatever its dependencies do", async () => {
    const broken = harness({
      now: () => {
        throw new Error("clock")
      },
      pathname: () => {
        throw new Error("location")
      },
    })
    expect(() => broken.reporter.record({ code: "boundary_error" })).not.toThrow()
    const h = harness()
    h.reporter.attach(async () => {
      throw new TypeError("Illegal invocation")
    })
    h.reporter.record({ code: "boundary_error" })
    await h.runScheduled()
    await expect(h.reporter.flush()).resolves.toBeUndefined()
  })

  it("drops a batch whose send fails instead of retrying it", async () => {
    const h = harness()
    let attempts = 0
    h.reporter.attach(async () => {
      attempts += 1
      throw new TypeError("Failed to fetch")
    })
    h.reporter.record({ code: "gateway_unreachable" })
    await h.runScheduled()
    await h.runScheduled()
    expect(attempts).toBe(1)
    expect(h.reporter.pending()).toHaveLength(0)
  })

  it("ignores a report raised while a report is being sent, so a failing report cannot loop", async () => {
    const h = harness()
    let sends = 0
    h.reporter.attach(async () => {
      sends += 1
      h.reporter.record({ code: "fetch_failed", errorCode: "network" })
      throw new TypeError("Failed to fetch")
    })
    h.reporter.record({ code: "boundary_error" })
    await h.runScheduled()
    await h.runScheduled()
    await h.runScheduled()
    expect(sends).toBe(1)
    expect(h.reporter.pending()).toHaveLength(0)
  })

  it("still sends through a released sender for a short grace period, then keeps events for the next sign-in", async () => {
    const h = harness()
    const release = h.reporter.attach(recordingSender(h.sent))
    release()
    h.reporter.record({ code: "boundary_error", errorCode: "unexpected" })
    await h.reporter.flush()
    expect(h.sent).toHaveLength(1)
    h.setNow(START + ClientEvents.RELEASE_GRACE_MS + 1)
    h.reporter.record({ code: "boundary_error" })
    await h.reporter.flush()
    expect(h.sent).toHaveLength(1)
    expect(h.reporter.pending()).toHaveLength(1)
  })

  it("replaces a sender on the next sign-in and ignores the old release", async () => {
    const h = harness()
    const first: ClientEventsRequest[] = []
    const releaseFirst = h.reporter.attach(recordingSender(first))
    h.reporter.attach(recordingSender(h.sent))
    releaseFirst()
    h.reporter.record({ code: "fetch_failed" })
    await h.runScheduled()
    expect(first).toHaveLength(0)
    expect(h.sent).toHaveLength(1)
  })

  it("names an unusable client version as unknown", () => {
    const h = harness({ clientVersion: "1.0 <script>" })
    h.reporter.record({ code: "fetch_failed" })
    expect(h.reporter.pending()[0]?.clientVersion).toBe(ClientEvents.UNKNOWN_VERSION)
  })
})

describe("the client events sender", () => {
  it("posts the batch as JSON to the gateway client events route", async () => {
    const calls: Array<{ url: string; init: RequestInit | undefined }> = []
    const fetchImpl = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init })
        return new Response(null, { status: 202 })
      },
      { preconnect: globalThis.fetch.preconnect },
    )
    const send = createClientEventsSenderWith(fetchImpl, () => "https://gateway.example")
    const body = {
      events: [{ code: "fetch_failed", route: "/", clientVersion: "0.1.0", occurredAt: "2026-11-24T10:00:00.000Z" }],
    } as const
    await send(ClientEventsRequest.parse(body))
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe("https://gateway.example/api/v1/client-events")
    expect(calls[0]?.init?.method).toBe("POST")
    expect(ClientEventsRequest.parse(JSON.parse(String(calls[0]?.init?.body)))).toEqual(ClientEventsRequest.parse(body))
  })
})
