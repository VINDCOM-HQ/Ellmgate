import { afterEach, describe, expect, it } from "bun:test"
import {
  ENGINE_SESSION_EXPIRED_CODE,
  SESSION_EXPIRED_EVENT,
  announceSessionRestored,
  isEngineSessionExpired,
  onSessionRestored,
  sessionExpiryCode,
  withSessionExpiry,
} from "./session-expiry"

const envelope = (code: string, status = 401) => JSON.stringify({ error: { code, message: "x", status } })

const seen: string[] = []
const codes: string[] = []
const listener = (event: Event) => {
  seen.push("expired")
  codes.push(sessionExpiryCode(event))
}

afterEach(() => {
  window.removeEventListener(SESSION_EXPIRED_EVENT, listener)
  seen.length = 0
  codes.length = 0
})

describe("session expiry from the engine", () => {
  it("recognises the engine sign_in.expired event", () => {
    expect(isEngineSessionExpired("sign_in.expired")).toBe(true)
    expect(isEngineSessionExpired("session.changed")).toBe(false)
  })

  it("announces an engine 401 session_expired answer and still returns it unchanged", async () => {
    window.addEventListener(SESSION_EXPIRED_EVENT, listener)
    const fetcher = withSessionExpiry(async () => new Response(envelope(ENGINE_SESSION_EXPIRED_CODE), { status: 401 }))
    const response = await fetcher("http://127.0.0.1:4096/api/v1/sessions")
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: { code: "session_expired", message: "x", status: 401 } })
    expect(seen).toEqual(["expired"])
  })

  it("treats the engine's reauthentication_required answer the same way", async () => {
    window.addEventListener(SESSION_EXPIRED_EVENT, listener)
    const fetcher = withSessionExpiry(async () => new Response(envelope("reauthentication_required"), { status: 401 }))
    await fetcher("http://127.0.0.1:4096/api/v1/sign-in")
    expect(seen).toEqual(["expired"])
  })

  it("ignores the old flat body shape", async () => {
    window.addEventListener(SESSION_EXPIRED_EVENT, listener)
    const fetcher = withSessionExpiry(
      async () => new Response(JSON.stringify({ code: "session_expired", message: "x" }), { status: 401 }),
    )
    await fetcher("http://127.0.0.1:4096/api/v1/sessions")
    expect(seen).toEqual([])
  })

  it("carries the engine's code on the announcement so clients can tell the cases apart", async () => {
    window.addEventListener(SESSION_EXPIRED_EVENT, listener)
    const answer = (code: string) => withSessionExpiry(async () => new Response(envelope(code), { status: 401 }))
    await answer("session_expired")("http://127.0.0.1:4096/api/v1/sessions")
    await answer("reauthentication_required")("http://127.0.0.1:4096/api/v1/sign-in")
    await answer("unauthorized")("http://127.0.0.1:4096/api/v1/sign-in")
    window.dispatchEvent(new CustomEvent(SESSION_EXPIRED_EVENT))
    expect(codes).toEqual(["session_expired", "reauthentication_required", "session_expired"])
  })

  it("ignores other failures", async () => {
    window.addEventListener(SESSION_EXPIRED_EVENT, listener)
    const plain401 = withSessionExpiry(async () => new Response("Sign in to access local sessions", { status: 401 }))
    const forbidden = withSessionExpiry(
      async () => new Response(envelope(ENGINE_SESSION_EXPIRED_CODE, 403), { status: 403 }),
    )
    await plain401("http://127.0.0.1:4096/api/v1/sessions")
    await forbidden("http://127.0.0.1:4096/api/v1/sessions")
    expect(seen).toEqual([])
  })
})

describe("session restored after signing in again", () => {
  it("runs the listener when the session comes back", () => {
    const restored: string[] = []
    const stop = onSessionRestored(() => restored.push("restored"))
    announceSessionRestored()
    stop()
    expect(restored).toEqual(["restored"])
  })

  it("stops listening once the returned function is called", () => {
    const restored: string[] = []
    const stop = onSessionRestored(() => restored.push("restored"))
    stop()
    announceSessionRestored()
    expect(restored).toEqual([])
  })
})
