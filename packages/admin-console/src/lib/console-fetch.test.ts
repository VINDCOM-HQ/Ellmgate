import { describe, expect, it } from "bun:test"
import { z } from "zod"
import { errorEnvelope } from "@vindcom/platform-core/http/error-body"
import {
  ConsoleApiError,
  consoleApiError,
  createConsoleFetch,
  readConsoleData,
  type ConsoleFetchEvent,
} from "#lib/console-fetch.ts"

type Sent = { readonly url: string; readonly init: RequestInit; readonly headers: Headers }

const REQUEST_ID = "0192f1c2-7a4e-7fee-9dcc-bbaa99887766"

function harness(reply: (sent: Sent) => Response | Promise<Response> = () => new Response("{}"), csrf = "csrf-1") {
  const sent: Sent[] = []
  const events: ConsoleFetchEvent[] = []
  const client = createConsoleFetch({
    fetch: async (url, init) => {
      const entry = { url, init, headers: new Headers(init.headers) }
      sent.push(entry)
      return reply(entry)
    },
    csrfToken: () => csrf,
    requestId: () => REQUEST_ID,
  })
  client.subscribe((event) => {
    events.push(event)
  })
  return { client, sent, events }
}

function envelope(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify(errorEnvelope({ status, code, message, requestId: REQUEST_ID })), {
    status,
    headers: { "content-type": "application/json", "x-ellmgate-error-code": code },
  })
}

describe("consoleFetch headers", () => {
  it("sends the CSRF token on every unsafe method and never on safe ones", async () => {
    const { client, sent } = harness()
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "post"]) {
      await client.fetch("/api/v1/models", { method })
    }
    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      await client.fetch("/api/v1/models", { method })
    }
    await client.fetch("/api/v1/models")
    expect(sent.slice(0, 5).map((entry) => entry.headers.get("x-csrf-token"))).toEqual(Array(5).fill("csrf-1"))
    expect(sent.slice(5).map((entry) => entry.headers.get("x-csrf-token"))).toEqual([null, null, null, null])
  })

  it("mints one UUIDv7 Idempotency-Key per POST and keeps a key the caller chose", async () => {
    const { client, sent } = harness()
    await client.fetch("/api/v1/models", { method: "POST" })
    await client.fetch("/api/v1/models", { method: "POST" })
    await client.fetch("/api/v1/models", { method: "POST", headers: { "idempotency-key": "caller-chosen-key-0001" } })
    await client.fetch("/api/v1/models", { method: "PATCH" })
    const keys = sent.map((entry) => entry.headers.get("idempotency-key"))
    expect(keys[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(keys[1]).not.toBe(keys[0])
    expect(keys[2]).toBe("caller-chosen-key-0001")
    expect(keys[3]).toBeNull()
  })

  it("replaces a CSRF token a caller set by hand with the session token", async () => {
    const { client, sent } = harness()
    await client.fetch("/api/v1/models", { method: "POST", headers: { "x-csrf-token": "stale" } })
    expect(sent[0]?.headers.get("x-csrf-token")).toBe("csrf-1")
  })

  it("sends no CSRF header when the session has no token", async () => {
    const { client, sent } = harness(undefined, "")
    await client.fetch("/api/v1/models", { method: "POST" })
    expect(sent[0]?.headers.has("x-csrf-token")).toBe(false)
  })

  it("asks for JSON unless the caller asked for something else", async () => {
    const { client, sent } = harness()
    await client.fetch("/api/v1/models")
    await client.fetch("/api/v1/assistant/events", { headers: { Accept: "text/event-stream" } })
    expect(sent.map((entry) => entry.headers.get("accept"))).toEqual(["application/json", "text/event-stream"])
  })

  it("sends a fresh x-request-id on every call", async () => {
    const { client, sent } = harness()
    await client.fetch("/api/v1/models")
    expect(sent[0]?.headers.get("x-request-id")).toBe(REQUEST_ID)
  })

  it("names the console as the calling component on every call", async () => {
    const { client, sent } = harness()
    await client.fetch("/api/v1/models")
    await client.fetch("/api/v1/models", { method: "POST", headers: { "x-ellmgate-client": "tui/9; api=1; rev=1" } })
    for (const entry of sent) {
      expect(entry.headers.get("x-ellmgate-client")).toMatch(/^console\/[A-Za-z0-9.+-]+; api=1; rev=\d+$/)
    }
  })

  it("keeps the caller's headers, body and signal and sends cookies to the console only", async () => {
    const { client, sent } = harness()
    const controller = new AbortController()
    await client.fetch("/api/v1/models", {
      method: "PUT",
      headers: { "Content-Type": "application/json", "If-Match": '"v1"' },
      body: "{}",
      signal: controller.signal,
    })
    expect(sent[0]?.headers.get("content-type")).toBe("application/json")
    expect(sent[0]?.headers.get("if-match")).toBe('"v1"')
    expect(sent[0]?.init.body).toBe("{}")
    expect(sent[0]?.init.signal).toBe(controller.signal)
    expect(sent[0]?.init.credentials).toBe("same-origin")
  })
})

describe("consoleFetch targets", () => {
  it("calls only console paths, so the CSRF token never leaves the origin", async () => {
    const { client, sent } = harness()
    for (const target of [
      "https://evil.example/api/v1/models",
      "//evil.example/api/v1/models",
      "/\\evil.example/api",
      "api/v1/models",
      "",
    ]) {
      await expect(client.fetch(target, { method: "POST" })).rejects.toBeInstanceOf(TypeError)
    }
    expect(sent).toEqual([])
  })
})

describe("consoleFetch events", () => {
  it("reports the server health header on each response", async () => {
    const { client, events } = harness(
      () => new Response("{}", { headers: { "x-ellmgate-system-health": "degraded" } }),
    )
    await client.fetch("/api/v1/models")
    expect(events).toEqual([{ kind: "response", path: "/api/v1/models", status: 200, health: "degraded" }])
  })

  it("ignores a health header outside the known values", async () => {
    const { client, events } = harness(() => new Response("{}", { headers: { "x-ellmgate-system-health": "fine" } }))
    await client.fetch("/api/v1/models")
    expect(events).toEqual([{ kind: "response", path: "/api/v1/models", status: 200, health: null }])
  })

  it("reports a 401 as unauthorized after the response, and waits for the listener", async () => {
    const order: string[] = []
    const { client, events } = harness(() => envelope(401, "unauthorized", "Authentication is required"))
    client.subscribe(async (event) => {
      if (event.kind !== "unauthorized") return
      await Promise.resolve()
      order.push("listener")
    })
    const response = await client.fetch("/api/v1/models")
    order.push("caller")
    expect(response.status).toBe(401)
    expect(events.map((event) => event.kind)).toEqual(["response", "unauthorized"])
    expect(order).toEqual(["listener", "caller"])
  })

  it("does not treat a refused sign-in, setup or password change as a lost session", async () => {
    const { client, events } = harness(() => envelope(401, "invalid_credentials", "Invalid credentials"))
    await client.fetch("/api/v1/browser-sessions", { method: "POST" })
    await client.fetch("/api/v1/browser-sessions/current/refreshes", { method: "POST" })
    await client.fetch("/api/v1/setup", { method: "POST" })
    await client.fetch("/api/v1/me/password", { method: "PUT" })
    expect(events.map((event) => event.kind)).toEqual(["response", "response", "response", "response"])
  })

  it("treats a 401 on a route that only shares a prefix with the sign-in family as a lost session", async () => {
    const { client, events } = harness(() => envelope(401, "unauthorized", "Authentication is required"))
    await client.fetch("/api/v1/browser-sessionsx")
    expect(events.map((event) => event.kind)).toEqual(["response", "unauthorized"])
  })

  it("reports a network failure and rethrows it", async () => {
    const { client, events } = harness(() => {
      throw new TypeError("offline")
    })
    await expect(client.fetch("/api/v1/models")).rejects.toThrow("offline")
    expect(events).toEqual([{ kind: "network_error", path: "/api/v1/models" }])
  })

  it("stops telling a listener once it unsubscribes", async () => {
    const { client } = harness()
    const seen: ConsoleFetchEvent[] = []
    const unsubscribe = client.subscribe((event) => {
      seen.push(event)
    })
    unsubscribe()
    await client.fetch("/api/v1/models")
    expect(seen).toEqual([])
  })

  it("keeps answering when a listener throws", async () => {
    const { client } = harness()
    client.subscribe(() => {
      throw new Error("listener failed")
    })
    const response = await client.fetch("/api/v1/models")
    expect(response.status).toBe(200)
  })
})

describe("consoleApiError", () => {
  it("reads the house error envelope", async () => {
    const error = await consoleApiError(envelope(409, "conflict", "Already exists"), "Could not save")
    expect(error).toBeInstanceOf(ConsoleApiError)
    expect(error.status).toBe(409)
    expect(error.code).toBe("conflict")
    expect(error.message).toBe("Already exists")
    expect(error.requestId).toBe(REQUEST_ID)
  })

  it("shows validation issues instead of the generic message", async () => {
    const body = errorEnvelope({
      status: 400,
      code: "invalid_request",
      message: "The request is not valid",
      details: { issues: [{ path: "name", message: "Required" }] },
    })
    const error = await consoleApiError(new Response(JSON.stringify(body), { status: 400 }), "Could not save")
    expect(error.message).toBe("name: Required")
  })

  it("never guesses at a body that is not the envelope", async () => {
    for (const body of ['{"error":"Forbidden"}', '{"error":{"message":"x"}}', "<html>", ""]) {
      const error = await consoleApiError(new Response(body, { status: 403 }), "Could not save")
      expect(error.message).toBe("Could not save")
      expect(error.code).toBeNull()
      expect(error.status).toBe(403)
    }
  })

  it("takes the code from the error header when the body has none", async () => {
    const response = new Response("", { status: 429, headers: { "x-ellmgate-error-code": "rate_limited" } })
    const error = await consoleApiError(response, "Slow down")
    expect(error.code).toBe("rate_limited")
  })
})

describe("readConsoleData", () => {
  const Model = z.object({ id: z.string() }).strict()

  it("returns the validated data member of a success body", async () => {
    const response = new Response(JSON.stringify({ data: { id: "m1" } }))
    expect(await readConsoleData(response, Model, "Could not load")).toEqual({ id: "m1" })
  })

  it("throws the house error for a failure status", async () => {
    const failure = readConsoleData(envelope(404, "not_found", "Not found"), Model, "Could not load")
    await expect(failure).rejects.toMatchObject({ status: 404, code: "not_found", message: "Not found" })
  })

  it("throws an unexpected-reply error for a 2xx body that breaks the schema", async () => {
    for (const body of ['{"data":{"id":1}}', '{"id":"m1"}', "not json"]) {
      const failure = readConsoleData(new Response(body), Model, "Could not load")
      await expect(failure).rejects.toMatchObject({ status: 200, code: "unexpected_reply", message: "Could not load" })
    }
  })
})
