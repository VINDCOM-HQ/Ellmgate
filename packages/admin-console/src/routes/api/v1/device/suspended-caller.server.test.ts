import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"

const TENANT = "a0000000-0000-4000-8000-000000000001"
const SUBJECT = "oidc-subject-1"

let authenticated = true
let caller: { id: string; email: string; displayName: string; suspendedAt: Date | null } | undefined
let dbTouched = false

import * as actualAuth from "#lib/server/auth.ts"
mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireAuth: async () => {
    if (!authenticated) throw new ApiError(401, "Unauthorized")
    return { tenantId: TENANT, userId: SUBJECT, email: "member@corp.example", roles: [], session: null }
  },
}))

mock.module("#lib/server/agent-caller.ts", () => ({
  findAgentCallerUser: async (tenantId: string, subject: string) =>
    tenantId === TENANT && subject === SUBJECT ? caller : undefined,
}))

mock.module("#db", () => ({
  db: () => {
    dbTouched = true
    throw new Error("database must not be reached for a suspended caller")
  },
  withTenantDbTransaction: async () => {
    dbTouched = true
    throw new Error("database must not be reached for a suspended caller")
  },
}))

const bootstrap = await import("./bootstrap/+server")
const config = await import("./config/+server")

function event(path: string, method = "GET") {
  return {
    request: new Request(`http://localhost${path}`, { method }),
    url: new URL(`http://localhost${path}`),
  } as never
}

describe("suspended caller on agent bootstrap and config", () => {
  beforeEach(() => {
    authenticated = true
    dbTouched = false
    caller = {
      id: "u-1",
      email: "member@corp.example",
      displayName: "Member",
      suspendedAt: new Date("2026-10-05T00:00:00Z"),
    }
  })

  for (const [name, call] of [
    ["POST bootstrap", () => bootstrap.POST(event("/api/v1/device/bootstrap"))],
    ["GET config", () => config.GET(event("/api/v1/device/config"))],
    ["HEAD config", () => config.HEAD(event("/api/v1/device/config", "HEAD"))],
  ] as const) {
    it(`${name} refuses a suspended user with account_suspended`, async () => {
      const res = await call()
      expect(res.status).toBe(403)
      expect(await res.json()).toMatchObject({
        error: { code: "account_suspended", message: "Your account has been suspended by your organisation." },
      })
      expect(dbTouched).toBe(false)
    })

    it(`${name} returns 401 when unauthenticated`, async () => {
      authenticated = false
      expect((await call()).status).toBe(401)
    })
  }
})
