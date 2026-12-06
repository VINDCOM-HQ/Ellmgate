import { describe, it, expect, mock, beforeEach, afterAll } from "bun:test"

let setupOpen = false
let setupChecks = 0
let sessionReads = 0

mock.module("#lib/server/session-store.ts", () => ({
  SessionStore: {
    get: async () => {
      sessionReads += 1
      return null
    },
  },
}))

mock.module("#lib/server/first-run-setup.ts", () => ({
  FIRST_RUN_SETUP_UNAVAILABLE: "Setup is not available.",
  firstRunSetupOpen: async () => {
    setupChecks += 1
    return setupOpen
  },
}))

const { load } = await import("./+page.server")

type Load = (event: { url: URL; cookies: { get: (name: string) => string | undefined } }) => Promise<unknown>

async function run(returnUrl: string | null) {
  const url = new URL("https://console.example.com/login")
  if (returnUrl !== null) url.searchParams.set("returnUrl", returnUrl)
  return (load as unknown as Load)({ url, cookies: { get: () => "session-1" } })
}

beforeEach(() => {
  setupOpen = false
  setupChecks = 0
  sessionReads = 0
})

async function redirectLocation(action: () => Promise<unknown>): Promise<{ status: number; location: string } | null> {
  try {
    await action()
    return null
  } catch (error) {
    const { status, location } = error as { status: number; location: string }
    return { status, location }
  }
}

describe("/login load", () => {
  it("redirects to /setup on the server while the deployment has never been initialised", async () => {
    setupOpen = true
    expect(await redirectLocation(() => run(null))).toEqual({ status: 302, location: "/setup" })
    expect(setupChecks).toBe(1)
  })

  it("renders the console sign-in form once the deployment is initialised", async () => {
    expect(await run(null)).toEqual({})
  })

  it("does not take part in app sign-in: an authorization return URL is neither read nor honoured", async () => {
    expect(await run("/api/oidc/token?client_id=ellmgate-tui")).toEqual({})
    expect(sessionReads).toBe(0)
  })
})

afterAll(() => {
  mock.restore()
})
