import { describe, it, expect, mock, beforeEach, afterAll } from "bun:test"

let setupOpen = true

mock.module("#lib/server/first-run-setup.ts", () => ({
  FIRST_RUN_SETUP_UNAVAILABLE: "Setup is not available.",
  firstRunSetupOpen: async () => setupOpen,
}))

const { load } = await import("./+page.server")

async function outcome(): Promise<unknown> {
  try {
    return await (load as unknown as () => Promise<unknown>)()
  } catch (error) {
    const { status, location } = error as { status: number; location: string }
    return { status, location }
  }
}

describe("/setup load", () => {
  beforeEach(() => {
    setupOpen = true
  })

  it("renders the first-run form while the deployment has never been initialised", async () => {
    expect(await outcome()).toEqual({})
  })

  it("sends the browser to /login once the deployment is initialised", async () => {
    setupOpen = false
    expect(await outcome()).toEqual({ status: 302, location: "/login" })
  })
})

afterAll(() => {
  mock.restore()
})
