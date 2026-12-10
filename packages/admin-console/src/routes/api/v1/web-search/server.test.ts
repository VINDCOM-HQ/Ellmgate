import { describe, it, expect, mock, beforeEach } from "bun:test"
import { GLOBAL_ADMINISTRATOR_PERMISSIONS } from "#lib/built-in-roles.ts"
import type { SQL } from "drizzle-orm"
import { ApiError } from "#lib/server/api-utils.ts"
import { FOREIGN_TENANT_ID, HOME_TENANT_ID, rowMatches } from "#lib/server/route-access.test-fixture.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"

import * as __actualEnv from "#runtime-env"
mock.module("#runtime-env", () => ({ ...__actualEnv, env: () => ({}) }))

type AuthMode = "admin" | "member" | "unauthenticated"
let authMode: AuthMode = "admin"
const requiredPermissions: string[] = []
let published = 0
const CSRF_TOKEN = "csrf-token-web-search"

mock.module("#lib/server/auth.ts", () => ({
  requireAuth: async () => {
    if (authMode === "unauthenticated") throw new ApiError(401, "Unauthorized")
    return { tenantId: HOME_TENANT_ID, userId: "u", session: { csrfToken: CSRF_TOKEN } }
  },
  requireRole: async (_request: Request, permission: string) => {
    requiredPermissions.push(permission)
    if (authMode === "unauthenticated") throw new ApiError(401, "Unauthorized")
    if (authMode === "member") throw new ApiError(403, "Forbidden")
    return { tenantId: HOME_TENANT_ID, userId: "u", session: { csrfToken: CSRF_TOKEN } }
  },
  validateCsrf: (request: Request, session: { csrfToken: string }) => {
    if (request.headers.get("x-csrf-token") !== session.csrfToken) throw new ApiError(403, "CSRF validation failed")
  },
}))
mock.module("#lib/server/department-auth.ts", () => ({
  getMergedPermissionFlags: async () => (authMode === "admin" ? { ...GLOBAL_ADMINISTRATOR_PERMISSIONS } : {}),
}))
mock.module("#lib/server/config-publisher.ts", () => ({
  ConfigPublisher: {
    publishConfigChanged: () => {
      published += 1
    },
  },
}))

type Row = Record<string, unknown>
const FOREIGN_ROW: Row = Object.freeze({
  id: "f9000000-0000-4000-8000-0000000000aa",
  tenantId: FOREIGN_TENANT_ID,
  mode: "allowlist",
  blockedDomains: ["foreign.example"],
  blockedCategories: [],
  allowedDomains: ["foreign-allowed.example"],
  enabled: false,
})
let storedRow: Row | null = null
let foreignRow: Row = { ...FOREIGN_ROW }

function tenantRows(): Row[] {
  return [...(storedRow ? [{ tenantId: HOME_TENANT_ID, ...storedRow }] : []), foreignRow]
}

function writeRow(row: Row): void {
  if (row.tenantId === FOREIGN_TENANT_ID) foreignRow = row
  else storedRow = row
}

function selectWhere(condition: SQL) {
  const matched = () => tenantRows().filter((row) => rowMatches(row, condition))
  return { limit: async () => matched(), for: async () => matched() }
}

function policyDb() {
  return {
    select: () => ({ from: () => ({ where: selectWhere }) }),
    insert: () => ({
      values: (values: Row) => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            const exists = tenantRows().some((row) => row.tenantId === values.tenantId)
            if (exists) return []
            const created = {
              id: "a1000000-0000-4000-8000-0000000000aa",
              mode: "blocklist",
              blockedDomains: [],
              blockedCategories: [],
              allowedDomains: [],
              enabled: true,
              enforcement: "enforce",
              recordSearchTerms: false,
              allowLocalServices: true,
              ...values,
            }
            writeRow(created)
            return [{ id: created.id }]
          },
        }),
      }),
    }),
    update: () => ({
      set: (values: Row) => ({
        where: (condition: SQL) => ({
          returning: async () => {
            const matched = tenantRows().filter((row) => rowMatches(row, condition))
            const updated = matched.map((row) => ({ ...row, ...values }))
            updated.forEach(writeRow)
            return updated
          },
        }),
      }),
    }),
  }
}

mock.module("#db", () => ({
  db: () => ({
    ...policyDb(),
    transaction: async <T>(run: (tx: ReturnType<typeof policyDb>) => Promise<T>): Promise<T> => {
      const snapshot = { storedRow, foreignRow }
      try {
        return await run(policyDb())
      } catch (error) {
        storedRow = snapshot.storedRow
        foreignRow = snapshot.foreignRow
        throw error
      }
    },
  }),
}))

type AuditCall = { resource?: string; action?: string; details?: Record<string, unknown> }
const audits: AuditCall[] = []
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, _status: number, options?: AuditCall) => {
    audits.push({ ...options })
  },
}))

const { GET, PATCH } = await import("./+server")

function get() {
  return GET({ request: new Request("http://localhost/api/v1/web-search") } as never)
}

async function currentTag(): Promise<string | null> {
  return (await get()).headers.get("etag")
}

type PutOptions = { ifMatch?: string | null; csrf?: boolean }

async function put(body: unknown, options: PutOptions = {}) {
  const ifMatch = options.ifMatch === undefined ? await currentTag() : options.ifMatch
  const headers: Record<string, string> = { "content-type": "application/json" }
  if (ifMatch) headers["If-Match"] = ifMatch
  if (options.csrf !== false) headers["x-csrf-token"] = CSRF_TOKEN
  return PATCH({
    request: new Request("http://localhost/api/v1/web-search", {
      method: "PATCH",
      headers,
      body: JSON.stringify(body),
    }),
  } as never)
}

beforeEach(() => {
  storedRow = null
  foreignRow = { ...FOREIGN_ROW }
  authMode = "admin"
  requiredPermissions.length = 0
  published = 0
  audits.length = 0
})

describe("the Web Access policy version", () => {
  it("sends a strong ETag with the default policy", async () => {
    const response = await get()
    expect(response.headers.get("etag")).toMatch(/^"[0-9a-f]{16}"$/)
  })

  it("refuses a save that names no version with 428 and changes nothing", async () => {
    const response = await put({ enabled: false }, { ifMatch: null })
    expect(response.status).toBe(428)
    expect((await response.json()).error.code).toBe("precondition_required")
    expect(storedRow).toBeNull()
    expect(published).toBe(0)
    expect(audits).toEqual([])
  })

  it("refuses a malformed If-Match with 400", async () => {
    const response = await put({ enabled: false }, { ifMatch: "not-a-tag" })
    expect(response.status).toBe(400)
    expect(storedRow).toBeNull()
  })

  it("saves against the version read and answers the new ETag", async () => {
    const before = await currentTag()
    const response = await put({ enabled: false }, { ifMatch: before })
    expect(response.status).toBe(200)
    const after = response.headers.get("etag")
    expect(after).not.toBeNull()
    expect(after).not.toBe(before)
    expect(await currentTag()).toBe(after)
  })

  it("refuses a second save made from the same stale version with 412 and keeps the first", async () => {
    const read = await currentTag()
    expect((await put({ allowedDomains: ["first.example"] }, { ifMatch: read })).status).toBe(200)
    const stale = await put({ allowedDomains: ["second.example"] }, { ifMatch: read })
    expect(stale.status).toBe(412)
    expect((await stale.json()).error.code).toBe("precondition_failed")
    expect(storedRow?.allowedDomains).toEqual(["first.example"])
    expect(published).toBe(1)
    expect(audits).toHaveLength(1)
  })

  it("does not create a row when the first save is refused as stale", async () => {
    const response = await put({ enabled: false }, { ifMatch: '"0000000000000000"' })
    expect(response.status).toBe(412)
    expect(storedRow).toBeNull()
  })

  it("never accepts a weak tag", async () => {
    const tag = await currentTag()
    const response = await put({ enabled: false }, { ifMatch: `W/${tag}` })
    expect(response.status).toBe(412)
  })

  it("accepts a version that is one of several listed", async () => {
    const tag = await currentTag()
    const response = await put({ enabled: false }, { ifMatch: `"0000000000000000", ${tag}` })
    expect(response.status).toBe(200)
  })

  it("keeps the same version when an empty update changes nothing", async () => {
    await put({ enabled: false })
    const before = await currentTag()
    const response = await put({}, { ifMatch: before })
    expect(response.status).toBe(200)
    expect(response.headers.get("etag")).toBe(before)
  })
})

describe("the Web Access policy is the caller's own tenant's", () => {
  it("reads only the caller's tenant policy", async () => {
    const { data } = await (await get()).json()
    expect(data.allowedDomains).toEqual([])
    expect(data.mode).toBe("blocklist")
  })

  it("never changes another tenant's policy", async () => {
    await put({ allowedDomains: ["home.example"], mode: "allowlist" })
    expect(foreignRow).toEqual(FOREIGN_ROW)
    expect(storedRow?.allowedDomains).toEqual(["home.example"])
  })

  it("refuses a body that names a tenant and changes no tenant's policy", async () => {
    const response = await put({ tenantId: FOREIGN_TENANT_ID, enabled: false })
    expect(response.status).toBe(400)
    expect(foreignRow).toEqual(FOREIGN_ROW)
    expect(storedRow).toBeNull()
  })
})

describe("the Web Access policy save is CSRF-guarded", () => {
  it("is classified for the CSRF check on writes only", () => {
    expect(requiresCsrfCheck("/api/v1/web-search", "PATCH")).toBe(true)
    expect(requiresCsrfCheck("/api/v1/web-search", "GET")).toBe(false)
  })

  it("refuses a save without the CSRF token with 403 and changes nothing", async () => {
    const response = await put({ enabled: false }, { csrf: false })
    expect(response.status).toBe(403)
    expect(storedRow).toBeNull()
    expect(published).toBe(0)
  })
})

describe("Web Access policy audit", () => {
  it("audits the first save with no before state", async () => {
    await put({ enabled: false, blockedDomains: ["example.com"] })
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({
      resource: "web_search_policy",
      action: "web_search_policy.update",
      details: { change: { v: 1, fields: expect.arrayContaining(["enabled", "blockedDomains"]), masked: [] } },
    })
    expect(audits[0]?.details).not.toHaveProperty("after")
  })

  it("audits a change by the changed field names only", async () => {
    await put({ enabled: true })
    audits.length = 0
    await put({ enabled: false })
    expect(audits[0]?.details).toEqual({ change: { v: 1, fields: ["enabled"], masked: [] } })
  })

  it("writes no audit for a refused save", async () => {
    authMode = "member"
    await put({ enabled: false })
    expect(audits).toEqual([])
  })
})

describe("who may read and change the Web Access policy", () => {
  it("refuses to save for a request with no session", async () => {
    authMode = "unauthenticated"
    const response = await put({ enabled: false })
    expect(response.status).toBe(401)
    expect(storedRow).toBeNull()
    expect(published).toBe(0)
  })

  it("refuses to save for a signed-in user who is not an administrator", async () => {
    authMode = "member"
    const response = await put({ enabled: false })
    expect(response.status).toBe(403)
    expect(storedRow).toBeNull()
    expect(published).toBe(0)
  })

  it("requires the admin permission to save", async () => {
    await put({ enabled: true })
    expect(requiredPermissions).toEqual(["manage_ai"])
  })

  it("refuses to read for a request with no session", async () => {
    authMode = "unauthenticated"
    expect((await get()).status).toBe(401)
  })

  it("lets other signed-in users read the policy without caching it", async () => {
    await put({ enabled: false })
    authMode = "member"
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect((await response.json()).data.enabled).toBe(false)
  })
})

describe("the search index is not an admin setting", () => {
  it("reports no search index choice when nothing is configured", async () => {
    const { data } = await (await get()).json()
    expect("searchBackend" in data).toBe(false)
    expect("searxngUrl" in data).toBe(false)
  })

  it("reports no search index choice for a stored policy", async () => {
    await put({ enabled: true })
    const { data } = await (await get()).json()
    expect("searchBackend" in data).toBe(false)
    expect("searxngUrl" in data).toBe(false)
  })

  it.each([
    { searchBackend: "searxng", searxngUrl: "http://searxng.internal:8080" },
    { searchBackend: "native" },
    { searxngUrl: "http://searxng.internal:8080" },
    { searxngUrl: null },
    { searchBackend: "byo" },
  ])("refuses an update that tries to choose the search index %p", async (body) => {
    const response = await put({ enabled: false, ...body })
    expect(response.status).toBe(400)
    const { error } = await response.json()
    expect(JSON.stringify(error)).toContain("deployment operator")
    expect(storedRow).toBeNull()
    expect(published).toBe(0)
  })
})

describe("the Web Access enforcement and search term settings", () => {
  it("defaults to enforce without recording search terms when nothing is configured", async () => {
    const response = await GET({ request: new Request("http://localhost/api/v1/web-search") } as never)
    const { data } = await response.json()
    expect(data.enforcement).toBe("enforce")
    expect(data.recordSearchTerms).toBe(false)
  })

  it("creates a policy in observe mode with search terms recorded", async () => {
    const response = await put({ enforcement: "observe", recordSearchTerms: true })
    expect(response.status).toBe(200)
    const { data } = await response.json()
    expect(data.enforcement).toBe("observe")
    expect(data.recordSearchTerms).toBe(true)
  })

  it("creates a policy with safe defaults when the update names neither setting", async () => {
    await put({ mode: "blocklist" })
    expect(storedRow?.enforcement).toBe("enforce")
    expect(storedRow?.recordSearchTerms).toBe(false)
  })

  it("switches an existing policy back to enforce without touching search term recording", async () => {
    await put({ enforcement: "observe", recordSearchTerms: true })
    const response = await put({ enforcement: "enforce" })
    const { data } = await response.json()
    expect(data.enforcement).toBe("enforce")
    expect(data.recordSearchTerms).toBe(true)
  })

  it("rejects an unknown enforcement mode", async () => {
    const response = await put({ enforcement: "disabled" })
    expect(response.status).toBe(400)
    expect(storedRow).toBeNull()
  })

  it("rejects a non-boolean search term recording flag", async () => {
    const response = await put({ recordSearchTerms: "true" })
    expect(response.status).toBe(400)
  })
})

describe("the Web Access local services setting", () => {
  it("defaults to allowing local services when nothing is configured", async () => {
    const { data } = await (await get()).json()
    expect(data.allowLocalServices).toBe(true)
  })

  it("creates a policy that allows local services when the update does not name the setting", async () => {
    await put({ mode: "blocklist" })
    expect(storedRow?.allowLocalServices).toBe(true)
  })

  it("switches local services off and back on without touching other settings", async () => {
    await put({ enforcement: "observe" })
    const off = await (await put({ allowLocalServices: false })).json()
    expect(off.data.allowLocalServices).toBe(false)
    expect(off.data.enforcement).toBe("observe")
    const unchanged = await (await put({ recordSearchTerms: true })).json()
    expect(unchanged.data.allowLocalServices).toBe(false)
    const on = await (await put({ allowLocalServices: true })).json()
    expect(on.data.allowLocalServices).toBe(true)
  })

  it("reads a row that predates the column as allowing local services", async () => {
    storedRow = { mode: "blocklist", enabled: true }
    const { data } = await (await get()).json()
    expect(data.allowLocalServices).toBe(true)
  })

  it("rejects a non-boolean local services setting", async () => {
    const response = await put({ allowLocalServices: "false" })
    expect(response.status).toBe(400)
    expect(storedRow).toBeNull()
  })

  it("refuses the change to a non-admin", async () => {
    authMode = "member"
    const response = await put({ allowLocalServices: false })
    expect(response.status).toBe(403)
    expect(storedRow).toBeNull()
  })
})

describe("the Web Access categories", () => {
  it("stores category ids in canonical order", async () => {
    const response = await put({ blockedCategories: ["piracy", "extremism", "adult"] })
    expect(response.status).toBe(200)
    expect(storedRow?.blockedCategories).toEqual(["adult", "piracy", "extremism"])
  })

  it("rejects a retired category name", async () => {
    const response = await put({ blockedCategories: ["torrents"] })
    expect(response.status).toBe(400)
    expect(storedRow).toBeNull()
  })

  it("rejects an unknown category", async () => {
    const response = await put({ blockedCategories: ["adult", "not-a-category"] })
    expect(response.status).toBe(400)
    expect(storedRow).toBeNull()
  })

  it("drops a stored category id the pack does not know", async () => {
    storedRow = { mode: "blocklist", enabled: true, blockedCategories: ["piracy", "retired-id", "gambling"] }
    const { data } = await (await get()).json()
    expect(data.blockedCategories).toEqual(["gambling", "piracy"])
  })

  it("accepts professional networking as its own category", async () => {
    await put({ blockedCategories: ["professional-networking"] })
    expect(storedRow?.blockedCategories).toEqual(["professional-networking"])
  })
})
