import { describe, it, expect, mock, beforeAll, afterAll } from "bun:test"
import type { SessionData } from "./session-store"

import * as __actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({
  ...__actualEnv,
  isSecureCookies: () => false,
  cookieSameSite: () => "strict" as const,
}))

const cookieSet = mock(() => undefined)

const session = {
  csrfToken: "csrf-token-abc",
  absoluteTimeoutMs: 8 * 60 * 60 * 1000,
} as SessionData

let ensureCsrfCookie: typeof import("./csrf-cookie-sync").ensureCsrfCookie

beforeAll(async () => {
  ;({ ensureCsrfCookie } = await import("./csrf-cookie-sync"))
})

describe("ensureCsrfCookie", () => {
  it("sets __csrf when cookie is missing", () => {
    cookieSet.mockClear()
    const cookies = {
      get: () => undefined,
      set: cookieSet,
    } as unknown as import("@sveltejs/kit").Cookies

    ensureCsrfCookie(cookies, session)
    expect(cookieSet).toHaveBeenCalledWith(
      "__csrf",
      "csrf-token-abc",
      expect.objectContaining({
        path: "/",
        httpOnly: false,
      }),
    )
  })

  it("does not reset __csrf when cookie matches session token", () => {
    cookieSet.mockClear()
    const matchingCookies = {
      get: (name: string) => (name === "__csrf" ? "csrf-token-abc" : undefined),
      set: cookieSet,
    } as unknown as import("@sveltejs/kit").Cookies

    ensureCsrfCookie(matchingCookies, session)
    expect(cookieSet).not.toHaveBeenCalled()
  })
})

afterAll(() => {
  mock.restore()
})
