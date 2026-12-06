import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import { PgDialect } from "drizzle-orm/pg-core"
import type { SQL } from "drizzle-orm"
import { ApiError } from "#lib/server/api-utils.ts"
import * as actualAuth from "#lib/server/auth.ts"
import type { DeviceSession } from "#lib/server/enrollment/device-sessions.ts"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const FOREIGN_TENANT = "b0000000-0000-1000-8000-000000000002"
const USER = "10000000-0000-4000-8000-000000000001"
const OTHER = "10000000-0000-4000-8000-000000000002"

type Auth = { tenantId: string; userId: string; email: string; roles: string[]; session: null }

const dialect = new PgDialect()
const conditions: SQL[] = []
let rows: unknown[] = []
let authResult: Auth
let authFailure: ApiError | null
let sessions: DeviceSession[] = []
const sessionTenants: string[] = []

function chain(): Record<string, unknown> {
  const builder: Record<string, unknown> = {}
  for (const name of ["select", "from", "leftJoin", "innerJoin", "orderBy", "limit", "groupBy"]) {
    builder[name] = () => builder
  }
  builder.where = (condition: SQL) => {
    conditions.push(condition)
    return builder
  }
  builder.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
    Promise.resolve(rows).then(resolve, reject)
  return builder
}

mock.module("#db", () => ({ db: () => chain(), withTenantDbTransaction: async () => [] }))
mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireRole: async () => {
    if (authFailure) throw authFailure
    return authResult
  },
}))
mock.module("#lib/server/enrollment/user-key-policy.ts", () => ({
  loadUserKeyPolicy: async () => ({
    requireEnrolledDeviceMode: "off",
    userKeyCapDefault: 25,
    userKeyDormantDays: 90,
    attestationMaxAgeHours: 24,
  }),
  invalidateUserKeyPolicy: () => {},
}))
mock.module("#lib/server/enrollment/user-key-admin.ts", () => ({
  loadDeviceSessions: async (tenantId: string) => {
    sessionTenants.push(tenantId)
    return { sessions, attestationMaxAgeHours: 24 }
  },
  usersById: async () => new Map(),
  userKeyCountsByActivation: async () => new Map(),
}))
mock.module("#lib/server/server-logger.ts", () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
}))

const reportRoute = await import("./+server")
const devicesRoute = await import("./devices/+server")
const usersRoute = await import("./users/+server")
const { encodeActivationCursor, encodeUserCursor, activationFilterKey } = await import(
  "#lib/server/enrollment/page-cursor.ts"
)

async function get(module: { GET: (event: never) => Response | Promise<Response> }, path: string): Promise<Response> {
  const url = new URL(`https://console.example.com${path}`)
  return module.GET({ request: new Request(url), url } as never)
}

function params(): unknown[][] {
  return conditions.map((condition) => dialect.sqlToQuery(condition).params)
}

beforeEach(() => {
  authResult = {
    tenantId: TENANT,
    userId: "local:admin@example.test",
    email: "a@example.test",
    roles: ["admin"],
    session: null,
  }
  authFailure = null
  conditions.length = 0
  sessionTenants.length = 0
  rows = []
  sessions = []
})

afterAll(() => mock.restore())

const routes = [
  { name: "report", module: reportRoute, path: "/api/v1/enrollment-adoption" },
  { name: "devices", module: devicesRoute, path: "/api/v1/enrollment-adoption/devices?state=attestable" },
  { name: "users", module: usersRoute, path: "/api/v1/enrollment-adoption/users?tier=refused" },
]

describe("adoption routes: access control", () => {
  it("answers 401 without authentication and 403 without the admin permission", async () => {
    for (const status of [401, 403]) {
      authFailure = new ApiError(status, "denied")
      for (const route of routes) expect((await get(route.module, route.path)).status).toBe(status)
    }
    expect(conditions).toEqual([])
    expect(sessionTenants).toEqual([])
  })

  it("serves GET only, so any other method is refused by the router", () => {
    for (const route of routes) {
      expect(Object.keys(route.module).filter((name) => /^[A-Z]+$/.test(name))).toEqual(["GET"])
    }
  })

  it("answers with no-store and scopes every query to the caller's tenant", async () => {
    for (const route of routes) {
      const response = await get(route.module, route.path)
      expect(response.status).toBe(200)
      expect(response.headers.get("cache-control")).toBe("no-store")
    }
    expect(params().length).toBeGreaterThan(0)
    for (const values of params()) {
      expect(values).toContain(TENANT)
      expect(values).not.toContain(FOREIGN_TENANT)
    }
    expect(sessionTenants).toEqual([TENANT])
  })

  it("refuses a tenant id in the query instead of honouring it", async () => {
    for (const route of routes) {
      const separator = route.path.includes("?") ? "&" : "?"
      expect((await get(route.module, `${route.path}${separator}tenantId=${FOREIGN_TENANT}`)).status).toBe(400)
    }
    expect(params().flat()).not.toContain(FOREIGN_TENANT)
  })
})

describe("GET /api/v1/enrollment-adoption", () => {
  it("returns a report with every device state", async () => {
    rows = []
    const body = await (await get(reportRoute, "/api/v1/enrollment-adoption")).json()
    expect(Object.keys(body.data.devices.states)).toHaveLength(5)
    expect(body.data.devices.total).toBe(0)
    expect(body.data.attestationMaxAgeHours).toBe(24)
  })
})

describe("GET /api/v1/enrollment-adoption/devices", () => {
  it("validates the state and the page size", async () => {
    for (const query of [
      "",
      "?state=tpm",
      "?state=attestable&limit=501",
      "?state=attestable&limit=0",
      "?state=attestable&cursor=a/b",
    ]) {
      expect((await get(devicesRoute, `/api/v1/enrollment-adoption/devices${query}`)).status).toBe(400)
    }
  })

  it("refuses a tampered cursor or one issued for another state with 400", async () => {
    const other = encodeActivationCursor(activationFilterKey({ status: "active", attestation: "non_windows" }), {
      t: "2027-01-15T08:00:00.000000Z",
      id: USER,
    })
    const valid = encodeActivationCursor(activationFilterKey({ status: "active", attestation: "attestable" }), {
      t: "2027-01-15T08:00:00.000000Z",
      id: USER,
    })
    for (const cursor of [other, `${valid}x`, "bm90LWpzb24"]) {
      expect(
        (await get(devicesRoute, `/api/v1/enrollment-adoption/devices?state=attestable&cursor=${cursor}`)).status,
      ).toBe(400)
    }
    expect(
      (await get(devicesRoute, `/api/v1/enrollment-adoption/devices?state=attestable&cursor=${valid}`)).status,
    ).toBe(200)
  })

  it("returns a page with no next cursor when the tenant has no more devices", async () => {
    const body = await (await get(devicesRoute, "/api/v1/enrollment-adoption/devices?state=attestable")).json()
    expect(body).toEqual({ data: [], nextCursor: null })
  })
})

describe("GET /api/v1/enrollment-adoption/users", () => {
  it("validates the tier and the page size", async () => {
    for (const query of ["", "?tier=admitted", "?tier=refused&limit=600"]) {
      expect((await get(usersRoute, `/api/v1/enrollment-adoption/users${query}`)).status).toBe(400)
    }
  })

  it("lists the users who would be refused, with a cursor bound to the tier", async () => {
    sessions = [
      { userId: USER, device: "a:1", tier: "attestedFresh" },
      { userId: USER, device: "a:2", tier: "asserted" },
      { userId: OTHER, device: "a:3", tier: "attestedFresh" },
    ]
    const body = await (await get(usersRoute, "/api/v1/enrollment-adoption/users?tier=refused&limit=1")).json()
    expect(body.data.map((item: { userId: string }) => item.userId)).toEqual([USER])
    expect(body.nextCursor).toBeNull()
    const cursor = encodeUserCursor("asserted", USER)
    expect((await get(usersRoute, `/api/v1/enrollment-adoption/users?tier=refused&cursor=${cursor}`)).status).toBe(400)
  })
})
