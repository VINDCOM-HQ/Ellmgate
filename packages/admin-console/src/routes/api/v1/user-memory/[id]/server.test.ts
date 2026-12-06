import { beforeEach, describe, expect, it, mock } from "bun:test"
import {
  FOREIGN_TENANT_ID,
  HOME_TENANT_ID,
  MEMBER_USER_ID,
  createAccessSimulator,
  createFakeDb,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"

const PATH = "/api/v1/user-memory"
const OWNER_ROW_ID = "c1000000-0000-4000-8000-000000000001"
const COLLEAGUE_ROW_ID = "c2000000-0000-4000-8000-000000000002"
const OWN_MEMORY_ID = "f1000000-0000-4000-8000-000000000001"
const COLLEAGUE_MEMORY_ID = "f2000000-0000-4000-8000-000000000002"
const FOREIGN_MEMORY_ID = "f9000000-0000-4000-8000-000000000009"
const CREATED = new Date("2026-11-01T00:00:00.000Z")

function memory(id: string, tenantId: string, userId: string, content: string) {
  return {
    id,
    tenantId,
    userId,
    content,
    category: "preference",
    source: "explicit",
    confidence: 0.9,
    accessCount: 0,
    lastAccessedAt: null,
    expiresAt: null,
    createdAt: CREATED,
    updatedAt: CREATED,
  }
}

const access = createAccessSimulator()
const fake = createFakeDb({
  user: [
    { id: OWNER_ROW_ID, tenantId: HOME_TENANT_ID, entraObjectId: MEMBER_USER_ID, idpUserId: MEMBER_USER_ID },
    { id: COLLEAGUE_ROW_ID, tenantId: HOME_TENANT_ID, entraObjectId: "someone-else", idpUserId: "someone-else" },
  ],
  user_memory: [
    memory(OWN_MEMORY_ID, HOME_TENANT_ID, OWNER_ROW_ID, "Prefers short answers."),
    memory(COLLEAGUE_MEMORY_ID, HOME_TENANT_ID, COLLEAGUE_ROW_ID, "Colleague note."),
    memory(FOREIGN_MEMORY_ID, FOREIGN_TENANT_ID, OWNER_ROW_ID, "Foreign note."),
  ],
})

mock.module("#lib/server/auth.ts", () => ({ requireAuth: access.requireAuth }))
mock.module("#db", () => ({ db: fake.db }))

const { GET } = await import("./+server")

const read = (id: string) => GET(routeEvent(`http://localhost${PATH}/${id}`, { method: "GET" }, { id }))

beforeEach(() => {
  access.signIn(principal())
})

describe("GET /api/v1/user-memory/{id}", () => {
  it("answers 401 without a session", async () => {
    access.signOut()
    expect((await read(OWN_MEMORY_ID)).status).toBe(401)
  })

  it("answers 404 to a signed-in user who is not provisioned, without reading other rows", async () => {
    access.signIn(principal({ userId: "not-provisioned" }))
    expect((await read(OWN_MEMORY_ID)).status).toBe(404)
  })

  it("needs no CSRF token because it only reads", () => {
    expect(requiresCsrfCheck(`${PATH}/${OWN_MEMORY_ID}`, "GET")).toBe(false)
  })

  it("reads the caller's own memory", async () => {
    const response = await read(OWN_MEMORY_ID)
    expect(response.status).toBe(200)
    const body = (await response.json()) as { data: { id: string; content: string; createdAt: string } }
    expect(body.data).toMatchObject({ id: OWN_MEMORY_ID, content: "Prefers short answers." })
    expect(body.data.createdAt).toBe("2026-11-01T00:00:00.000Z")
  })

  it("answers 404 for a colleague's memory and for a memory of another tenant", async () => {
    expect((await read(COLLEAGUE_MEMORY_ID)).status).toBe(404)
    expect((await read(FOREIGN_MEMORY_ID)).status).toBe(404)
  })

  it("answers 400 invalid_request with an issue at id for a malformed id", async () => {
    const response = await read("../profile")
    expect(response.status).toBe(400)
    const body = (await response.json()) as { error: { code: string; details: { issues: Array<{ path: string }> } } }
    expect(body.error.code).toBe("invalid_request")
    expect(body.error.details.issues.map((issue) => issue.path)).toEqual(["id"])
  })
})
