import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import { ConsoleCookieNames } from "#lib/console-cookie-names.ts"
import { isSecureCookies } from "#runtime-env"

let session: Record<string, unknown> | null = null
let notice: { resetAt: Date; resetBy: string | null } | null = null
const noticeLookups: Array<Record<string, unknown>> = []

const SESSION_COOKIE = ConsoleCookieNames.session(isSecureCookies())

mock.module("#lib/server/session-store.ts", () => ({
  SessionStore: { get: async () => session },
}))
mock.module("#lib/server/session-auth-mode.ts", () => ({
  sessionForAuthMode: async <T>(value: T): Promise<T> => value,
}))

mock.module("#lib/server/local-admin.ts", () => ({
  LocalAdmin: {
    passwordResetNotice: async (input: Record<string, unknown>) => {
      noticeLookups.push(input)
      return notice
    },
  },
}))

const { load } = await import("./+page.server")

type Load = (event: { url: URL; cookies: { get: (name: string) => string | undefined } }) => Promise<{
  email: string
  returnUrl: string | null
  resetNotice: { resetAt: string; resetBy: string | null } | null
}>

async function run(options: { cookie?: boolean; returnUrl?: string } = {}) {
  const url = new URL("https://console.example.com/login/change-password")
  if (options.returnUrl) url.searchParams.set("returnUrl", options.returnUrl)
  try {
    return {
      data: await (load as unknown as Load)({
        url,
        cookies: { get: (name) => ((options.cookie ?? true) && name === SESSION_COOKIE ? "session-1" : undefined) },
      }),
    }
  } catch (error) {
    return { redirect: error as { status: number; location: string } }
  }
}

beforeEach(() => {
  session = {
    tenantId: "tenant-1",
    userId: "local:member@corp.example",
    email: "member@corp.example",
    passwordChangeRequired: true,
  }
  notice = null
  noticeLookups.length = 0
})

describe("/login/change-password load", () => {
  it("shows the form to a session that must change its password", async () => {
    expect(await run()).toEqual({ data: { email: "member@corp.example", returnUrl: null, resetNotice: null } })
  })

  it("tells the user who reset their password and when, looking up only their own row", async () => {
    notice = { resetAt: new Date("2026-11-07T09:30:00.000Z"), resetBy: "Alex Admin" }
    expect((await run()).data?.resetNotice).toEqual({ resetAt: "2026-11-07T09:30:00.000Z", resetBy: "Alex Admin" })
    expect(noticeLookups).toEqual([{ tenantId: "tenant-1", userId: "local:member@corp.example" }])
  })

  it("keeps a safe same-origin return path and drops an unsafe one", async () => {
    expect((await run({ returnUrl: "/users" })).data?.returnUrl).toBe("/users")
    expect((await run({ returnUrl: "https://evil.example/" })).data?.returnUrl).toBeNull()
  })

  it("sends a visitor without a session to sign in", async () => {
    expect((await run({ cookie: false })).redirect).toMatchObject({ status: 303, location: "/login" })
    session = null
    expect((await run()).redirect).toMatchObject({ status: 303, location: "/login" })
  })

  it("sends a session that has no forced change back to the console", async () => {
    session = { tenantId: "tenant-1", userId: "local:member@corp.example", email: "member@corp.example" }
    expect((await run()).redirect).toMatchObject({ status: 303, location: "/" })
  })
})

afterAll(() => {
  mock.restore()
})
