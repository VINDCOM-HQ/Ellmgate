import { describe, expect, it } from "bun:test"
import { isRedirect } from "@sveltejs/kit"
import { load } from "./+page.server"

function redirectOf(run: () => unknown): { status: number; location: string } {
  try {
    run()
  } catch (error) {
    if (isRedirect(error)) return { status: error.status, location: error.location }
    throw error
  }
  throw new Error("expected a redirect")
}

describe("/encryption", () => {
  it("sends old links to the Encryption & keys section of Settings", () => {
    const loadEvent = {} as Parameters<typeof load>[0]
    expect(redirectOf(() => load(loadEvent))).toEqual({ status: 302, location: "/settings#encryption" })
  })
})
