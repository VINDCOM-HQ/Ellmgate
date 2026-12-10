import { beforeEach, describe, expect, it, mock } from "bun:test"
import { requiresCsrfCheck } from "#lib/server/request-path.ts"
import {
  HOME_TENANT_ID,
  adminPrincipal,
  createAccessSimulator,
  principal,
  routeEvent,
} from "#lib/server/route-access.test-fixture.ts"

const access = createAccessSimulator()

type Row = Record<string, unknown>

const EXISTING_ID = "d1000000-0000-4000-8000-000000000001"
const OTHER_ID = "d1000000-0000-4000-8000-000000000002"

const state: { matches: Row[]; inserted: Row[]; updated: Row[]; uniqueViolation: boolean } = {
  matches: [],
  inserted: [],
  updated: [],
  uniqueViolation: false,
}

function skillRow(overrides: Row = {}): Row {
  return {
    id: EXISTING_ID,
    tenantId: HOME_TENANT_ID,
    name: "code-review",
    description: "Review code",
    content: "Review the diff",
    disabled: false,
    ...overrides,
  }
}

import * as __actualAuth from "#lib/server/auth.ts"
mock.module("#lib/server/auth.ts", () => ({
  ...__actualAuth,
  requireAuth: access.requireAuth,
  requireRole: access.requireRole,
}))

const auditDetails: Array<Record<string, unknown> | undefined> = []
mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (
    _auth: unknown,
    _request: Request,
    _status: number,
    options?: { details?: Record<string, unknown> },
  ) => {
    auditDetails.push(options?.details)
  },
}))

mock.module("#lib/server/config-publisher.ts", () => ({
  ConfigPublisher: { publishConfigChanged: () => undefined },
}))

function uniqueViolation(): Error {
  return Object.assign(new Error("duplicate key value violates unique constraint"), { code: "23505" })
}

function selectChain() {
  const rows = () => state.matches
  const chain = {
    from: () => chain,
    where: () => chain,
    limit: () => chain,
    then: (onFulfilled: (value: Row[]) => unknown) => Promise.resolve(rows()).then(onFulfilled),
  }
  return chain
}

mock.module("#db", () => ({
  db: () => ({
    select: () => selectChain(),
    insert: () => ({
      values: (values: Row) => ({
        returning: async () => {
          if (state.uniqueViolation) throw uniqueViolation()
          state.inserted.push(values)
          return [skillRow({ ...values, id: OTHER_ID })]
        },
      }),
    }),
    update: () => ({
      set: (values: Row) => ({
        where: () => ({
          returning: async () => {
            if (state.uniqueViolation) throw uniqueViolation()
            state.updated.push(values)
            return [skillRow(values)]
          },
        }),
      }),
    }),
  }),
}))

const { POST } = await import("./+server")
const { PATCH } = await import("./[id]/+server")

const body = { description: "Review code", content: "Review the diff" }

function postEvent(payload: unknown) {
  return routeEvent("http://localhost/api/v1/skills", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  })
}

function putEvent(id: string, payload: unknown) {
  return routeEvent(
    `http://localhost/api/v1/skills/${id}`,
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    },
    { id },
  )
}

beforeEach(() => {
  state.matches = []
  state.inserted = []
  state.updated = []
  state.uniqueViolation = false
  auditDetails.length = 0
  access.signIn(adminPrincipal())
})

describe("POST /api/v1/skills name rules", () => {
  it("rejects a non-admin with 403", async () => {
    access.signIn(principal({ flags: { use_agent: true } }))
    expect((await POST(postEvent({ ...body, name: "lint" }))).status).toBe(403)
    expect(state.inserted).toHaveLength(0)
  })

  it.each(["..", "../escape", "a/b", "C:", "CON", "nul", "a\u0000b", "skill.md"])(
    "rejects the unsafe name %p with 400",
    async (name) => {
      expect((await POST(postEvent({ ...body, name }))).status).toBe(400)
      expect(state.inserted).toHaveLength(0)
    },
  )

  it("rejects a name that differs from an existing skill only by case with 409", async () => {
    state.matches = [skillRow()]
    const res = await POST(postEvent({ ...body, name: "Code-Review" }))
    expect(res.status).toBe(409)
    expect(state.inserted).toHaveLength(0)
  })

  it("maps a concurrent unique-index violation to 409", async () => {
    state.uniqueViolation = true
    expect((await POST(postEvent({ ...body, name: "lint" }))).status).toBe(409)
  })

  it("creates a skill whose name is free", async () => {
    const res = await POST(postEvent({ ...body, name: "lint" }))
    expect(res.status).toBe(201)
    expect(state.inserted[0]?.name).toBe("lint")
  })
})

describe("PATCH /api/v1/skills/[id] name rules", () => {
  it("rejects renaming onto another skill's name ignoring case with 409", async () => {
    state.matches = [skillRow({ id: OTHER_ID, name: "lint" })]
    const res = await PATCH(putEvent(EXISTING_ID, { name: "LINT" }))
    expect(res.status).toBe(409)
    expect(state.updated).toHaveLength(0)
  })

  it("allows a skill to change only the case of its own name", async () => {
    state.matches = [skillRow()]
    const res = await PATCH(putEvent(EXISTING_ID, { name: "Code-Review" }))
    expect(res.status).toBe(200)
    expect(state.updated[0]?.name).toBe("Code-Review")
  })

  it("rejects an unsafe name with 400", async () => {
    expect((await PATCH(putEvent(EXISTING_ID, { name: "AUX" }))).status).toBe(400)
    expect(state.updated).toHaveLength(0)
  })

  it("updates other fields without a name check", async () => {
    state.matches = [skillRow({ id: OTHER_ID })]
    const res = await PATCH(putEvent(EXISTING_ID, { description: "Changed" }))
    expect(res.status).toBe(200)
    expect(auditDetails).toEqual([{ change: { v: 1, fields: ["description"], masked: [] } }])
  })
})

describe("/api/v1/skills CSRF guard", () => {
  it("requires a CSRF token for POST", () => {
    expect(requiresCsrfCheck("/api/v1/skills", "POST")).toBe(true)
  })
})
