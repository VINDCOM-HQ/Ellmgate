import { describe, expect, it } from "bun:test"
import { createHash } from "node:crypto"
import { BreachedPasswordLookup } from "#lib/server/breached-password-lookup.ts"

const PASSWORD = "violet kettle harbour 47"
const SHA1 = createHash("sha1").update(PASSWORD, "utf8").digest("hex").toUpperCase()
const PREFIX = SHA1.slice(0, 5)
const SUFFIX = SHA1.slice(5)
const OTHER_SUFFIX = "0".repeat(35)

type Captured = { readonly url: string; readonly init: RequestInit | undefined }
type WarnCall = { readonly message: string; readonly context: Record<string, unknown> }

function rangeBody(entries: readonly (readonly [string, number])[]): string {
  return entries.map(([suffix, count]) => `${suffix}:${count}`).join("\r\n")
}

function fakeFetch(respond: (url: string, init: RequestInit | undefined) => Promise<Response>): {
  readonly calls: Captured[]
  readonly fetch: BreachedPasswordLookup.Fetch
} {
  const calls: Captured[] = []
  return {
    calls,
    fetch: async (input, init) => {
      const url = String(input)
      calls.push({ url, init })
      return respond(url, init)
    },
  }
}

function recordingWarn(): { readonly warnings: WarnCall[]; readonly log: BreachedPasswordLookup.Log } {
  const warnings: WarnCall[] = []
  return {
    warnings,
    log: {
      warn: (message, context) => {
        warnings.push({ message, context })
      },
    },
  }
}

function hangsUntilAborted(_url: string, init: RequestInit | undefined): Promise<Response> {
  return new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal?.reason))
  })
}

describe("BreachedPasswordLookup.queryRange", () => {
  it("reports a hit when the local suffix appears with a positive count", async () => {
    const { calls, fetch } = fakeFetch(
      async () =>
        new Response(
          rangeBody([
            [OTHER_SUFFIX, 3],
            [SUFFIX, 42],
          ]),
        ),
    )
    expect(await BreachedPasswordLookup.queryRange(PASSWORD, { fetch })).toEqual({ status: "breached" })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.url).toBe(`https://api.pwnedpasswords.com/range/${PREFIX}`)
  })

  it("sends only the five-character prefix, padding, a User-Agent and never the password or full hash", async () => {
    const { calls, fetch } = fakeFetch(async () => new Response(rangeBody([[OTHER_SUFFIX, 1]])))
    await BreachedPasswordLookup.queryRange(PASSWORD, { fetch })
    const init = calls[0]?.init
    const headers = new Headers(init?.headers)
    expect(headers.get("Add-Padding")).toBe("true")
    expect(headers.get("User-Agent")).toBe(BreachedPasswordLookup.USER_AGENT)
    expect(init?.method ?? "GET").toBe("GET")
    expect(init?.body).toBeUndefined()
    expect(init?.redirect).toBe("error")
    expect(init?.signal).toBeInstanceOf(AbortSignal)
    const wire = `${calls[0]?.url} ${JSON.stringify([...headers.entries()])}`
    expect(wire).not.toContain(SUFFIX)
    expect(wire).not.toContain(encodeURIComponent(PASSWORD))
    expect(wire).not.toContain(PASSWORD)
  })

  it("reports clear when the suffix is absent", async () => {
    const { fetch } = fakeFetch(async () => new Response(rangeBody([[OTHER_SUFFIX, 7]])))
    expect(await BreachedPasswordLookup.queryRange(PASSWORD, { fetch })).toEqual({ status: "clear" })
  })

  it("treats a padding entry with count 0 as clear even when it carries the suffix", async () => {
    const { fetch } = fakeFetch(
      async () =>
        new Response(
          rangeBody([
            [OTHER_SUFFIX, 0],
            [SUFFIX, 0],
          ]),
        ),
    )
    expect(await BreachedPasswordLookup.queryRange(PASSWORD, { fetch })).toEqual({ status: "clear" })
  })

  it("compares the suffix case-insensitively", async () => {
    const { fetch } = fakeFetch(async () => new Response(rangeBody([[SUFFIX.toLowerCase(), 2]])))
    expect(await BreachedPasswordLookup.queryRange(PASSWORD, { fetch })).toEqual({ status: "breached" })
  })

  it("gives up after the timeout and reports the lookup unavailable", async () => {
    const { fetch } = fakeFetch(hangsUntilAborted)
    const started = Date.now()
    expect(await BreachedPasswordLookup.queryRange(PASSWORD, { fetch, timeoutMs: 25 })).toEqual({
      status: "unavailable",
      reason: "timeout",
    })
    expect(Date.now() - started).toBeLessThan(2_000)
  })

  it("defaults to a timeout of about three seconds", () => {
    expect(BreachedPasswordLookup.TIMEOUT_MS).toBe(3_000)
  })

  it("reports a network failure as unavailable", async () => {
    const { fetch } = fakeFetch(async () => {
      throw new TypeError("fetch failed")
    })
    expect(await BreachedPasswordLookup.queryRange(PASSWORD, { fetch })).toEqual({
      status: "unavailable",
      reason: "network",
    })
  })

  it("reports a non-200 answer as unavailable", async () => {
    const { fetch } = fakeFetch(async () => new Response("slow down", { status: 429 }))
    expect(await BreachedPasswordLookup.queryRange(PASSWORD, { fetch })).toEqual({
      status: "unavailable",
      reason: "http_status",
    })
  })

  it("reports a body that is not a range listing as unavailable rather than clear", async () => {
    const { fetch } = fakeFetch(async () => new Response("<html>captive portal</html>"))
    expect(await BreachedPasswordLookup.queryRange(PASSWORD, { fetch })).toEqual({
      status: "unavailable",
      reason: "malformed",
    })
  })
})

describe("BreachedPasswordLookup.isBreached", () => {
  it("never calls out when the lookup is off", async () => {
    const { calls, fetch } = fakeFetch(async () => new Response(rangeBody([[SUFFIX, 9]])))
    const { log } = recordingWarn()
    expect(await BreachedPasswordLookup.isBreached(PASSWORD, { mode: "off", fetch, log })).toBe(false)
    expect(calls).toHaveLength(0)
  })

  it("is off by default", async () => {
    const previous = process.env.PASSWORD_BREACH_LOOKUP
    delete process.env.PASSWORD_BREACH_LOOKUP
    try {
      const { calls, fetch } = fakeFetch(async () => new Response(rangeBody([[SUFFIX, 9]])))
      const { log } = recordingWarn()
      expect(await BreachedPasswordLookup.isBreached(PASSWORD, { fetch, log })).toBe(false)
      expect(calls).toHaveLength(0)
    } finally {
      if (previous !== undefined) process.env.PASSWORD_BREACH_LOOKUP = previous
    }
  })

  it("refuses a breached password when the lookup is on", async () => {
    const { fetch } = fakeFetch(async () => new Response(rangeBody([[SUFFIX, 9]])))
    const { log, warnings } = recordingWarn()
    expect(await BreachedPasswordLookup.isBreached(PASSWORD, { mode: "hibp", fetch, log })).toBe(true)
    expect(warnings).toEqual([])
  })

  it("accepts on the offline screen and logs a structured warning without secrets when the lookup times out", async () => {
    const { fetch } = fakeFetch(hangsUntilAborted)
    const { log, warnings } = recordingWarn()
    expect(await BreachedPasswordLookup.isBreached(PASSWORD, { mode: "hibp", fetch, log, timeoutMs: 25 })).toBe(false)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]?.context).toEqual({
      event: "password_screen.breach_lookup_unavailable",
      provider: "hibp",
      reason: "timeout",
    })
    const logged = JSON.stringify(warnings)
    expect(logged).not.toContain(PASSWORD)
    expect(logged).not.toContain(PREFIX)
    expect(logged).not.toContain(SUFFIX)
  })
})
