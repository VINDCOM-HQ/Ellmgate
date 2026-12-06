import { describe, expect, it } from "bun:test"
import {
  SafeErrorRecordSchema,
  describeError,
  safeErrorLogFields,
  sanitizeErrorContext,
  sanitizeErrorText,
} from "./safe-error"

const EMAIL = "admin@example.com"
const SEALED_TOKEN = "ek2:QmFzZTY0U2VhbGVkVG9rZW5DaXBoZXJ0ZXh0VmFsdWVGb3JUZXN0aW5nT25seQ=="
const TOKEN_HASH = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
const ROW_ID = "3f1c2b7e-8d4a-4c1b-9e2f-6a7b8c9d0e1f"
const TENANT_ID = "0b2d4f6a-1c3e-4a5b-8c7d-9e0f1a2b3c4d"
const INSERT_SQL =
  'insert into "enrollment_token" ("id", "tenant_id", "token_hash", "sealed_token", "agent_type", "use_count", "label", "created_by", "creator_email") values ($1, $2, $3, $4, $5, $6, $7, $8, $9)'
const PARAMS = [ROW_ID, TENANT_ID, TOKEN_HASH, SEALED_TOKEN, "TUI", 0, "", `local:${EMAIL}`, EMAIL]

class DrizzleQueryError extends Error {
  readonly query: string
  readonly params: unknown[]
  constructor(query: string, params: unknown[], cause?: unknown) {
    super(`Failed query: ${query}\nparams: ${params.join(",")}`)
    this.query = query
    this.params = params
    this.cause = cause
  }
}

class PostgresError extends Error {
  readonly code: string
  readonly where: string
  readonly detail: string
  readonly constraint_name: string
  readonly table_name: string
  readonly query: string
  readonly parameters: unknown[]
  constructor() {
    super(`invalid input syntax for type uuid: "local:${EMAIL}"`)
    this.name = "PostgresError"
    this.code = "22P02"
    this.where = `unnamed portal parameter $8 = '${EMAIL}'`
    this.detail = `Key (token_hash)=(${TOKEN_HASH}) already exists.`
    this.constraint_name = "enrollment_token_hash_unique"
    this.table_name = "enrollment_token"
    this.query = INSERT_SQL
    this.parameters = PARAMS
  }
}

function drizzleFailure(): DrizzleQueryError {
  const error = new DrizzleQueryError(INSERT_SQL, PARAMS, new PostgresError())
  error.stack = `Error: Failed query: ${INSERT_SQL}\nparams: ${PARAMS.join(",")}\n    at insertToken (C:\\build\\app\\packages\\admin-console\\src\\lib\\server\\enrollment.ts:42:11)\n    at async POST (/home/runner/work/app/src/routes/api/v1/enrollments/+server.ts:88:5)`
  return error
}

function expectNoSensitiveValues(serialised: string): void {
  expect(serialised).not.toContain(EMAIL)
  expect(serialised).not.toContain("example.com")
  expect(serialised).not.toContain(SEALED_TOKEN)
  expect(serialised).not.toContain("ek2:")
  expect(serialised).not.toContain(TOKEN_HASH)
  expect(serialised).not.toContain(ROW_ID)
  expect(serialised).not.toContain(TENANT_ID)
  expect(serialised).not.toContain("params")
  expect(serialised).not.toContain("values (")
  expect(serialised).not.toContain("unnamed portal")
  expect(serialised).not.toContain("C:\\build")
  expect(serialised).not.toContain("/home/runner")
}

describe("describeError", () => {
  it("reduces a Drizzle query failure to name, SQLSTATE and statement shape with no bound values", () => {
    const record = describeError(drizzleFailure(), { includeStack: false })
    expectNoSensitiveValues(JSON.stringify(record))
    expect(record.name).toBe("DrizzleQueryError")
    expect(record.code).toBe("22P02")
    expect(record.dbOperation).toBe("insert")
    expect(record.dbRelation).toBe("enrollment_token")
    expect(record.dbConstraint).toBe("enrollment_token_hash_unique")
    expect(record.message).toBeUndefined()
    expect(record.causes).toEqual(["PostgresError"])
    expect(record.stack).toBeUndefined()
    expect(SafeErrorRecordSchema.safeParse(record).success).toBe(true)
  })

  it("strips nested causes carrying params without leaking their messages", () => {
    const inner = Object.assign(new Error(`params: ${EMAIL},${SEALED_TOKEN}`), { params: PARAMS })
    const middle = new Error(`wrapped ${TOKEN_HASH}`, { cause: inner })
    const outer = new Error("outer failure", { cause: middle })
    const record = describeError(outer, { includeStack: false })
    expectNoSensitiveValues(JSON.stringify(record))
    expect(record.causes).toEqual(["Error", "Error"])
    expect(record.message).toBeUndefined()
  })

  it("bounds a self-referencing cause chain", () => {
    const looped = new Error("loop")
    Object.assign(looped, { cause: looped })
    const record = describeError(looped, { includeStack: false })
    expect((record.causes ?? []).length).toBeLessThanOrEqual(4)
  })

  it("omits the stack in production and keeps only path-stripped frames in development", () => {
    const production = describeError(drizzleFailure(), { includeStack: false })
    expect(production.stack).toBeUndefined()

    const development = describeError(drizzleFailure(), { includeStack: true })
    const frames = development.stack ?? []
    expect(frames.length).toBe(2)
    expect(frames[0]).toBe("at insertToken (enrollment.ts:42:11)")
    expect(frames[1]).toBe("at async POST (+server.ts:88:5)")
    expectNoSensitiveValues(JSON.stringify(development))
  })

  it("neutralises CR/LF and control characters in messages", () => {
    const record = describeError(new Error("bad input\r\nINFO forged entry\u0000\u001b[31m"), { includeStack: false })
    expect(record.message).not.toMatch(/[\r\n\u0000\u001b]/)
    expect(record.message).toContain("\\x0d\\x0a")
  })

  it("serialises non-Error throwables without dumping object contents", () => {
    expect(describeError({ password: "hunter2-secret", email: EMAIL }, { includeStack: false })).toEqual({
      name: "NonErrorThrown",
    })
    const thrown = describeError(`token ${SEALED_TOKEN} for ${EMAIL}`, { includeStack: false })
    expect(thrown.name).toBe("NonErrorThrown")
    expectNoSensitiveValues(JSON.stringify(thrown))
    expect(describeError(undefined, { includeStack: false })).toEqual({ name: "NonErrorThrown" })
  })

  it("keeps only well-formed codes and identifiers", () => {
    const error = Object.assign(new Error("connect failed"), {
      code: "ECONNREFUSED",
      constraint_name: `x'); drop table users; --`,
    })
    const record = describeError(error, { includeStack: false })
    expect(record.code).toBe("ECONNREFUSED")
    expect(record.dbConstraint).toBeUndefined()
    const bogus = describeError(Object.assign(new Error("x"), { code: `${EMAIL}` }), { includeStack: false })
    expect(bogus.code).toBeUndefined()
  })
})

describe("sanitizeErrorText", () => {
  it("removes failed-query SQL and params from a stringified Drizzle message", () => {
    const text = sanitizeErrorText(drizzleFailure().message)
    expectNoSensitiveValues(text)
    expect(text).toBe("Failed query (insert enrollment_token)")
  })

  it("redacts tokens, JWTs, bearer values, long hex and base64 secrets and emails", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk"
    const text = sanitizeErrorText(
      `egt_abcdef1234567890ABCDEF igk_ZYXWVU9876543210zyxwvu Bearer abcdefghijklmnopqrstuvwxyz012345 ${jwt} ${TOKEN_HASH} QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWZnaGlqa2xtbm9w ${EMAIL} ${SEALED_TOKEN}`,
    )
    expect(text).not.toContain("egt_abcdef")
    expect(text).not.toContain("igk_ZYX")
    expect(text).not.toContain("abcdefghijklmnopqrstuvwxyz012345")
    expect(text).not.toContain(jwt)
    expect(text).not.toContain("QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVph")
    expectNoSensitiveValues(text)
  })

  it("strips absolute Windows, POSIX and file URL paths", () => {
    const text = sanitizeErrorText(
      "ENOENT: no such file or directory, open 'C:\\Users\\example-user\\secret\\cfg.json' and /var/lib/app/data.db and file:///opt/app/x.js",
    )
    expect(text).not.toContain("example-user")
    expect(text).not.toContain("/var/lib")
    expect(text).not.toContain("/opt/app")
    expect(text).toContain("ENOENT")
  })

  it("caps the length", () => {
    expect(sanitizeErrorText("a ".repeat(5000)).length).toBeLessThanOrEqual(512)
  })
})

describe("safeErrorLogFields and sanitizeErrorContext", () => {
  it("flattens an error into bounded log fields", () => {
    const fields = safeErrorLogFields(drizzleFailure(), { includeStack: false })
    expectNoSensitiveValues(JSON.stringify(fields))
    expect(fields).toMatchObject({
      error: "DrizzleQueryError [22P02]",
      errorName: "DrizzleQueryError",
      errorCode: "22P02",
      dbOperation: "insert",
      dbRelation: "enrollment_token",
    })
  })

  it("sanitises error-like keys passed as strings or objects and leaves other keys alone", () => {
    const context = {
      error: drizzleFailure().message,
      detail: `Key (email)=(${EMAIL}) already exists`,
      reason: new PostgresError(),
      stack: drizzleFailure().stack,
      route: "/api/v1/enrollments",
      count: 3,
    }
    const sanitised = sanitizeErrorContext(context, { includeStack: false })
    expectNoSensitiveValues(JSON.stringify(sanitised))
    expect(sanitised.route).toBe("/api/v1/enrollments")
    expect(sanitised.count).toBe(3)
    expect(sanitised.stack).toBeUndefined()
    expect(sanitised.reason).toMatchObject({ error: "PostgresError [22P02]", errorCode: "22P02" })
    expect(context.error).toContain(EMAIL)
  })

  it("returns the context unchanged when no error-like keys are present", () => {
    const context = { route: "/x" }
    expect(sanitizeErrorContext(context, { includeStack: false })).toEqual({ route: "/x" })
    expect(sanitizeErrorContext(undefined, { includeStack: false })).toBeUndefined()
  })
})
