import { describe, it, expect, mock, beforeEach, afterAll } from "bun:test"

let admin = true
let saved = false
let savedError: Error | null = null

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => {
    if (!admin) {
      const { ApiError } = await import("#lib/server/api-utils.ts")
      throw new ApiError(403, "forbidden")
    }
    return { tenantId: "t", userId: "u" }
  },
}))

mock.module("#lib/server/identity-provider-store.ts", () => ({
  IdentityProviderStore: {
    isSaved: async () => {
      if (savedError) throw savedError
      return saved
    },
  },
}))

const { load } = await import("./+page.server")

async function run(): Promise<unknown> {
  return (load as unknown as (event: { request: Request }) => Promise<unknown>)({
    request: new Request("https://console.example.test/identity-provider"),
  })
}

describe("/identity-provider load", () => {
  beforeEach(() => {
    admin = true
    saved = false
    savedError = null
  })

  it("tells an administrator whether an identity provider is saved, licensed or not", async () => {
    expect(await run()).toEqual({ identityProviderSaved: false })
    saved = true
    expect(await run()).toEqual({ identityProviderSaved: true })
  })

  it("reveals nothing to a non-administrator", async () => {
    admin = false
    saved = true
    expect(await run()).toEqual({ identityProviderSaved: false })
  })

  it("reports nothing saved when the lookup fails", async () => {
    savedError = new Error("database unavailable")
    expect(await run()).toEqual({ identityProviderSaved: false })
  })
})

afterAll(() => {
  mock.restore()
})
