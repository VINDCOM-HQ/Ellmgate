import { describe, expect, it } from "bun:test"
import { bind, newScope } from "../case/render"
import { ControlCase } from "../case/schema"
import { type AuditRow, auditFailures, newRows } from "./audit"
import { bodyFailures, captureInto, capturedValue, matchesSubset } from "./checks"

const body = {
  data: [
    { id: "u-1", email: "a@example.com", roles: ["User"] },
    { id: "u-2", email: "b@example.com", roles: [] },
  ],
  error: { code: "forbidden", message: "This request is not allowed" },
}

function checks(...items: unknown[]): ControlCase.BodyCheck[] {
  return items.map((item) => ControlCase.BodyCheck.parse(item))
}

describe("body checks", () => {
  it("lacks passes only when no list item matches the subset", () => {
    const scope = newScope({})
    expect(bodyFailures(checks({ path: "data", lacks: { email: "c@example.com" } }), body, scope)).toEqual([])
    expect(bodyFailures(checks({ path: "data", lacks: { id: "u-2", email: "b@example.com" } }), body, scope)).toEqual([
      'body data has an item matching {"id":"u-2","email":"b@example.com"}',
    ])
    expect(bodyFailures(checks({ path: "error", lacks: { code: "x" } }), body, scope)).toEqual([
      "body error is not a list",
    ])
  })

  it("passes matching checks and renders templates in expected values", () => {
    const scope = newScope({})
    bind(scope, "principal", "viewer.id", "u-2")
    expect(
      bodyFailures(
        checks(
          { path: "data.1.id", equals: "{{principal:viewer.id}}" },
          { path: "data", length: 2 },
          { path: "data", contains: { email: "a@example.com" } },
          { path: "error.message", includes: "not allowed" },
          { path: "data.0.roles", includes: "User" },
          { path: "data.5", exists: false },
        ),
        body,
        scope,
      ),
    ).toEqual([])
  })

  it("names the path and what it saw when a check fails", () => {
    const failures = bodyFailures(
      checks({ path: "data.0.id", equals: "u-9" }, { path: "data", length: 3 }, { path: "missing", exists: true }),
      body,
      newScope({}),
    )
    expect(failures).toEqual([
      'body data.0.id is "u-1", expected "u-9"',
      "body data has length 2, expected 3",
      "body missing is missing",
    ])
  })

  it("matches nested subsets only when every field agrees", () => {
    expect(matchesSubset({ a: 1, b: { c: 2, d: 3 } }, { b: { c: 2 } })).toBe(true)
    expect(matchesSubset({ a: 1, b: { c: 2 } }, { b: { c: 3 } })).toBe(false)
    expect(matchesSubset(["a"], { a: 1 })).toBe(false)
  })
})

const ROWS: AuditRow[] = [
  {
    id: "r-3",
    actorId: "tenant-id",
    actorEmail: "owner@example.com",
    action: "create",
    resource: "user",
    resourceId: "u-2",
    details: { email: "b" },
  },
  {
    id: "r-2",
    actorId: "viewer-id",
    actorEmail: "viewer@example.com",
    action: "update",
    resource: "role",
    resourceId: null,
    details: null,
  },
]

describe("audit checks", () => {
  const actor = (caller: string) =>
    caller === "owner" ? "Owner@example.com" : caller === "viewer" ? "viewer@example.com" : null

  it("only looks at rows written after the step started", () => {
    expect(newRows([ROWS[1] as AuditRow], ROWS).map((row) => row.id)).toEqual(["r-3"])
  })

  it("finds a row by action, resource, resource id, actor and details", () => {
    const scope = newScope({})
    scope.captures.set("userId", "u-2")
    const wanted = ControlCase.AuditCheck.parse({
      action: "create",
      resource: "user",
      resourceId: "{{capture:userId}}",
      actor: "owner",
      detailsInclude: { email: "b" },
    })
    expect(auditFailures([wanted], ROWS, actor, scope)).toEqual([])
    expect(auditFailures([{ ...wanted, actor: "viewer" }], ROWS, actor, scope)).toEqual([
      "an audit row with action create, resource user, resource id {{capture:userId}}, by viewer was not written",
    ])
  })

  it("fails an absent check when a matching row was written", () => {
    const forbidden = ControlCase.AuditCheck.parse({ resource: "role", absent: true })
    expect(auditFailures([forbidden], ROWS, actor, newScope({}))).toEqual([
      "an audit row with resource role was written, which the case forbids",
    ])
    expect(auditFailures([forbidden], [], actor, newScope({}))).toEqual([])
  })
})

describe("anonymous audit actors", () => {
  it("matches only rows written without an actor", () => {
    const rows: AuditRow[] = [
      {
        id: "r-9",
        actorId: null,
        actorEmail: null,
        action: "login_failed",
        resource: "auth",
        resourceId: null,
        details: null,
      },
      {
        id: "r-8",
        actorId: "x",
        actorEmail: "owner@example.com",
        action: "create",
        resource: "user",
        resourceId: null,
        details: null,
      },
    ]
    const actor = (caller: string) => (caller === "anonymous" ? "" : null)
    const check = ControlCase.AuditCheck.parse({ actor: "anonymous", resource: "user" })
    expect(auditFailures([check], rows, actor, newScope({}))).toEqual([
      "an audit row with resource user, by anonymous was not written",
    ])
    expect(auditFailures([{ ...check, resource: "auth" }], rows, actor, newScope({}))).toEqual([])
  })
})

describe("captures", () => {
  const capture = (value: unknown) => ControlCase.Capture.parse(value)

  it("takes a path from the body, or from the first list item that matches the where fields", () => {
    const scope = newScope({})
    scope.captures.set("wanted", "u-2")
    expect(capturedValue(body, capture({ as: "x", from: "data.0.email" }), scope)).toBe("a@example.com")
    expect(
      capturedValue(
        body,
        capture({ as: "x", from: "email", where: { in: "data", matches: { id: "{{capture:wanted}}" } } }),
        scope,
      ),
    ).toBe("b@example.com")
    expect(
      capturedValue(body, capture({ as: "x", from: "email", where: { in: "data", matches: { id: "u-9" } } }), scope),
    ).toBeUndefined()
    expect(
      capturedValue(body, capture({ as: "x", from: "code", where: { in: "error", matches: { id: "u-1" } } }), scope),
    ).toBeUndefined()
  })

  it("records each capture or names what it could not find", () => {
    const scope = newScope({})
    const failures = captureInto(
      body,
      [
        capture({ as: "first", from: "data.0.id" }),
        capture({ as: "missing", from: "email", where: { in: "data", matches: { id: "u-9" } } }),
      ],
      scope,
      "console GET /api/v1/users",
    )
    expect(scope.captures.get("first")).toBe("u-1")
    expect(failures).toEqual([
      'console GET /api/v1/users returned nothing at email of the data item matching {"id":"u-9"}',
    ])
  })

  it("refuses a where with no fields", () => {
    expect(ControlCase.Capture.safeParse({ as: "x", from: "id", where: { in: "data", matches: {} } }).success).toBe(
      false,
    )
  })
})
