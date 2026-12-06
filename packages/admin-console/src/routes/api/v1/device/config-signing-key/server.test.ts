import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import * as actualSuspension from "#lib/server/account-suspension.ts"
import * as actualSigningKeys from "#lib/server/config-signing-keys.ts"

const TENANT = "11110000-0000-4000-8000-000000000001"

let authenticated = true
let suspended = false
const keyLookups: string[] = []

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => {
    if (!authenticated) throw new ApiError(401, "Unauthorized")
    return { tenantId: TENANT, userId: "idp-user", email: "user@corp.example", roles: [], session: null }
  },
}))
mock.module("#lib/server/account-suspension.ts", () => ({
  ...actualSuspension,
  assertCallerNotSuspended: async () => {
    if (suspended) throw new ApiError(403, "Account suspended", "account_suspended")
  },
}))
mock.module("#lib/server/config-signing-keys.ts", () => ({
  ...actualSigningKeys,
  loadPublicKeyInfo: async (tenantId: string) => {
    keyLookups.push(tenantId)
    return { tenantId, active: { kid: "k1", publicKey: "pk" }, chain: [] }
  },
}))

const { GET } = await import("./+server")

const read = () => GET({ request: new Request("http://localhost/api/v1/device/config-signing-key") } as never)

beforeEach(() => {
  authenticated = true
  suspended = false
  keyLookups.length = 0
})

describe("GET /api/v1/device/config-signing-key", () => {
  it("answers 401 without a credential and 403 to a suspended caller", async () => {
    authenticated = false
    expect((await read()).status).toBe(401)
    authenticated = true
    suspended = true
    expect((await read()).status).toBe(403)
    expect(keyLookups).toEqual([])
  })

  it("answers the caller's tenant public keys in a data envelope", async () => {
    const response = await read()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({
      data: { tenantId: TENANT, active: { kid: "k1", publicKey: "pk" }, chain: [] },
    })
    expect(keyLookups).toEqual([TENANT])
  })
})
