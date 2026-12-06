import { describe, expect, it } from "bun:test"
import { isHttpError, isRedirect } from "@sveltejs/kit"
import { ApiError } from "#lib/server/api-utils.ts"
import { asPageAuthFailure, guardPageLoad } from "./page-auth"

const URL_LICENSE = new URL("http://console.example.com/license?tab=details")

function caught(run: () => unknown): unknown {
  try {
    run()
  } catch (thrown) {
    return thrown
  }
  return undefined
}

describe("asPageAuthFailure", () => {
  it("sends a signed-out visitor to sign-in with the page as the return address", () => {
    const thrown = caught(() => asPageAuthFailure(new ApiError(401, "Authentication failed"), URL_LICENSE))
    expect(isRedirect(thrown)).toBe(true)
    if (isRedirect(thrown)) {
      expect(thrown.status).toBe(303)
      expect(thrown.location).toBe("/login?returnUrl=%2Flicense%3Ftab%3Ddetails")
    }
  })

  it("turns a permission refusal into a generic 403 page", () => {
    const thrown = caught(() => asPageAuthFailure(new ApiError(403, "Missing manage_platform"), URL_LICENSE))
    expect(isHttpError(thrown)).toBe(true)
    if (isHttpError(thrown)) {
      expect(thrown.status).toBe(403)
      expect(thrown.body.message).toBe("Access denied")
    }
  })

  it("passes any other error through unchanged", () => {
    const failure = new Error("database unavailable")
    expect(caught(() => asPageAuthFailure(failure, URL_LICENSE))).toBe(failure)
  })
})

describe("guardPageLoad", () => {
  it("returns the load result when the check passes", async () => {
    expect(await guardPageLoad(URL_LICENSE, async () => "ok")).toBe("ok")
  })

  it("redirects when the check reports the visitor is signed out", async () => {
    const thrown = await guardPageLoad(URL_LICENSE, async () => {
      throw new ApiError(401, "Authentication failed")
    }).catch((error: unknown) => error)
    expect(isRedirect(thrown)).toBe(true)
  })
})
