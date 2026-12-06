import { afterEach, describe, expect, it } from "bun:test"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { isStepUp } from "../console/steps"
import { ConsoleClient } from "./console-client"
import { retryAfterMs, SignInLimitError, type SignInLimitDeps, withinSignInLimit } from "./sign-in-limit"
import { freshState, loadState } from "./state"
import { keepOwnerCredentials, resumedOwnerSession } from "./stack"

const dirs: ScratchDir[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) removeScratchDirSync(dir)
})

type Recording = SignInLimitDeps & { readonly slept: number[]; readonly notices: string[] }

function recording(nowMs = 0): Recording {
  const slept: number[] = []
  const notices: string[] = []
  return {
    slept,
    notices,
    sleep: async (ms) => {
      slept.push(ms)
    },
    notice: (message) => notices.push(message),
    now: () => nowMs,
  }
}

function replies(
  ...statuses: [number, string | null][]
): () => Promise<{ readonly status: number; readonly retryAfter: string | null }> {
  const queue = [...statuses]
  return async () => {
    const [status, retryAfter] = queue.shift() ?? [500, null]
    return { status, retryAfter }
  }
}

describe("Retry-After", () => {
  it("reads seconds and HTTP dates and ignores anything else", () => {
    expect(retryAfterMs("287", 0)).toBe(287_000)
    expect(retryAfterMs(" 5 ", 0)).toBe(5000)
    expect(retryAfterMs("Thu, 01 Jan 1970 00:01:00 GMT", 30_000)).toBe(30_000)
    expect(retryAfterMs("soon", 0)).toBeNull()
    expect(retryAfterMs(null, 0)).toBeNull()
  })
})

describe("withinSignInLimit", () => {
  it("passes a reply that is not rate limited straight through without waiting", async () => {
    const deps = recording()
    const reply = await withinSignInLimit("the owner sign-in", replies([200, null]), deps)
    expect(reply.status).toBe(200)
    expect(deps.slept).toEqual([])
    expect(deps.notices).toEqual([])
  })

  it("waits out the Retry-After once, says so, and returns the next reply", async () => {
    const deps = recording()
    const reply = await withinSignInLimit("the owner sign-in", replies([429, "287"], [200, null]), deps)
    expect(reply.status).toBe(200)
    expect(deps.slept).toEqual([288_000])
    expect(deps.notices).toEqual([
      "the console sign-in rate limit refused the owner sign-in (429); its Retry-After of 287 s once before trying again",
    ])
  })

  it("caps the wait at a little over the five minute window and waits a minute when no Retry-After is given", async () => {
    const capped = recording()
    await withinSignInLimit("x", replies([429, "86400"], [201, null]), capped)
    expect(capped.slept).toEqual([311_000])
    const unstated = recording()
    await withinSignInLimit("x", replies([429, null], [201, null]), unstated)
    expect(unstated.slept).toEqual([61_000])
    expect(unstated.notices[0]).toContain("no Retry-After")
  })

  it("fails with the limit and what to do when the console refuses again after the one wait", async () => {
    const deps = recording()
    await expect(withinSignInLimit("the owner sign-in", replies([429, "5"], [429, "5"]), deps)).rejects.toBeInstanceOf(
      SignInLimitError,
    )
    expect(deps.slept).toHaveLength(1)
    await expect(withinSignInLimit("the owner sign-in", replies([429, "5"], [429, "5"]), recording())).rejects.toThrow(
      /refused the owner sign-in again \(429\) after the harness waited 5 s once: the console allows ten password sign-ins/,
    )
  })
})

describe("step-ups", () => {
  it("treats a console step that sends a password placeholder as a step-up unless it expects the limit", () => {
    expect(isStepUp({ body: { password: "{{owner:password}}" }, expectStatus: [200] })).toBe(true)
    expect(isStepUp({ body: { stepUp: { password: "{{principal:admin.password}}" } }, expectStatus: [201] })).toBe(true)
    expect(isStepUp({ body: { password: "{{owner:password}}" }, expectStatus: [429] })).toBe(false)
    expect(isStepUp({ body: { name: "x" }, expectStatus: [200] })).toBe(false)
    expect(isStepUp({ body: undefined, expectStatus: [200] })).toBe(false)
  })
})

type FakeConsole = {
  readonly url: string
  readonly port: number
  readonly signIns: number[]
  readonly stop: () => void
}

function fakeConsole(signInStatuses: readonly number[]): FakeConsole {
  const signIns: number[] = []
  const queue = [...signInStatuses]
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      const path = new URL(request.url).pathname
      if (path === "/api/v1/browser-sessions") {
        const status = queue.shift() ?? 201
        signIns.push(status)
        if (status === 429)
          return new Response(JSON.stringify({ error: { code: "rate_limited" } }), {
            status,
            headers: { "retry-after": "7", "content-type": "application/json" },
          })
        return new Response("{}", { status, headers: { "set-cookie": "__session=fresh-session-value; Path=/" } })
      }
      if (path === "/api/v1/getting-started") {
        const cookie = request.headers.get("cookie") ?? ""
        return new Response("{}", { status: cookie.includes("__session=kept-session-value") ? 200 : 401 })
      }
      return new Response("{}", { status: 404 })
    },
  })
  const port = server.port ?? 0
  return { url: `http://127.0.0.1:${port}`, port, signIns, stop: () => server.stop(true) }
}

describe("the owner's console session", () => {
  it("waits out one 429 on a session sign-in and keeps the cookies it is given", async () => {
    const server = fakeConsole([429, 201])
    try {
      const jars: Readonly<Record<string, string>>[] = []
      const deps = recording()
      const client = new ConsoleClient(server.url, null, { onCookies: (jar) => jars.push(jar), limit: deps })
      const result = await client.signInWith("owner@example.com", "pw")
      expect(result.status).toBe(201)
      expect(server.signIns).toEqual([429, 201])
      expect(deps.slept).toEqual([8000])
      expect(jars.at(-1)).toEqual({ __session: "fresh-session-value" })
      expect(new ConsoleClient(server.url, null, { cookies: client.cookieJar() }).signedIn).toBe(true)
    } finally {
      server.stop()
    }
  })

  it("resumes a session an earlier run kept while it still answers, and drops it once it does not", async () => {
    const server = fakeConsole([])
    const scratch = createScratchDirSync("cc-owner-session")
    dirs.push(scratch)
    try {
      const base = freshState({})
      const stack = { dir: scratch.path, state: { ...base, ports: { ...base.ports, console: server.port } } }
      expect(await resumedOwnerSession(stack)).toBeNull()
      keepOwnerCredentials(stack, { consoleCookies: { __session: "kept-session-value" } })
      expect((await resumedOwnerSession(stack))?.signedIn).toBe(true)
      expect(loadState(scratch.path)?.ownerCredentials.consoleCookies).toEqual({ __session: "kept-session-value" })
      keepOwnerCredentials(stack, { consoleCookies: { __session: "ended-session-value" } })
      expect(await resumedOwnerSession(stack)).toBeNull()
      expect(loadState(scratch.path)?.ownerCredentials.consoleCookies).toEqual({})
      expect(server.signIns).toEqual([])
    } finally {
      server.stop()
    }
  })
})
