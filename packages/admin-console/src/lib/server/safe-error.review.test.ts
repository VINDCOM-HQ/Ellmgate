import { describe, expect, it } from "bun:test"
import { credentialUrl } from "@vindcom/platform-core/testing/credential-fixtures"
import { describeError, safeErrorLogFields, sanitizeErrorContext, sanitizeErrorText } from "./safe-error"

const EMAIL = "admin@example.test"
const SEALED_TOKEN = "ek2:QmFzZTY0U2VhbGVkVG9rZW5DaXBoZXJ0ZXh0VmFsdWVGb3JUZXN0aW5nT25seQ=="
const TOKEN_HASH = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"
const ROW_ID = "3f1c2b7e-8d4a-4c1b-9e2f-6a7b8c9d0e1f"
const INSERT_SQL = 'insert into "enrollment_token" ("id", "token_hash", "creator_email") values ($1, $2, $3)'
const PARAMS = [ROW_ID, TOKEN_HASH, EMAIL]
const OPTIONS = { includeStack: false }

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
  readonly code = "22P02"
  readonly severity = "ERROR"
  readonly where = `unnamed portal parameter $3 = '${EMAIL}'`
  readonly detail = `Key (token_hash)=(${TOKEN_HASH}) already exists.`
  constructor() {
    super(`invalid input syntax for type uuid: "local:${EMAIL}"`)
    this.name = "PostgresError"
  }
}

class ReplyError extends Error {
  readonly command = { name: "set", args: [`session:${ROW_ID}`, SEALED_TOKEN, EMAIL] }
  constructor() {
    super("WRONGTYPE Operation against a key holding the wrong kind of value")
    this.name = "ReplyError"
  }
}

class JWTClaimValidationFailed extends Error {
  readonly payload = { sub: EMAIL, email: EMAIL, sid: ROW_ID }
  constructor() {
    super('"exp" claim timestamp check failed')
    this.name = "JWTClaimValidationFailed"
  }
}

function drizzleFailure(): DrizzleQueryError {
  return new DrizzleQueryError(INSERT_SQL, PARAMS, new PostgresError())
}

function expectNoSensitiveValues(serialised: string): void {
  for (const secret of [
    EMAIL,
    "example.test",
    SEALED_TOKEN,
    "ek2:",
    TOKEN_HASH,
    ROW_ID,
    "unnamed portal",
    "values (",
  ]) {
    expect(serialised).not.toContain(secret)
  }
}

describe("error-like values anywhere in the context", () => {
  it("replaces errors nested under arbitrary keys and inside arrays", () => {
    const sanitised = sanitizeErrorContext(
      {
        details: { error: new PostgresError(), inner: { deeper: new ReplyError() } },
        list: [new PostgresError(), new JWTClaimValidationFailed()],
        failure: drizzleFailure(),
      },
      OPTIONS,
    )
    const text = JSON.stringify(sanitised)
    expectNoSensitiveValues(text)
    expect(sanitised?.details).toMatchObject({
      error: { errorCode: "22P02" },
      inner: { deeper: { errorName: "ReplyError" } },
    })
    expect(sanitised?.list).toMatchObject([{ errorCode: "22P02" }, { errorName: "JWTClaimValidationFailed" }])
    expect(sanitised?.failure).toMatchObject({ errorName: "DrizzleQueryError", dbRelation: "enrollment_token" })
  })

  it("treats objects carrying stack, query, params, parameters or a SQLSTATE code as errors", () => {
    const sanitised = sanitizeErrorContext(
      {
        a: { stack: `Error: ${EMAIL}\n    at x (/srv/app/a.ts:1:1)` },
        b: { query: INSERT_SQL, params: PARAMS },
        c: { parameters: PARAMS },
        d: { code: "23505", severity: "ERROR", detail: `Key (email)=(${EMAIL}) already exists.` },
      },
      OPTIONS,
    )
    const text = JSON.stringify(sanitised)
    expectNoSensitiveValues(text)
    expect(text).not.toContain("/srv/app")
    expect(sanitised?.d).toMatchObject({ errorCode: "23505" })
  })

  it("drops nested stack keys and sanitises nested error-text keys", () => {
    const sanitised = sanitizeErrorContext(
      { outer: { stack: "at x (/srv/a.ts:1:1)", reason: `Failed query: x\nparams: ${EMAIL}`, ok: 1 } },
      OPTIONS,
    )
    expect(JSON.stringify(sanitised)).not.toContain(EMAIL)
    expect(sanitised?.outer).toMatchObject({ errorName: "NonErrorThrown" })
  })

  it("survives cycles, deep nesting and huge arrays with bounded output", () => {
    const cyclic: Record<string, unknown> = { label: "loop" }
    cyclic.self = cyclic
    const deep = Array.from({ length: 50 }).reduce<Record<string, unknown>>((inner) => ({ next: inner }), {
      leaf: "x",
    })
    const sanitised = sanitizeErrorContext(
      { cyclic, deep, big: Array.from({ length: 10_000 }, (_, index) => index) },
      OPTIONS,
    )
    const text = JSON.stringify(sanitised)
    expect(text).toContain("[Circular]")
    expect(text).toContain("[MaxDepth]")
    expect((sanitised?.big as unknown[]).length).toBeLessThanOrEqual(51)
  })
})

describe("bounded regex cost", () => {
  it("sanitises hostile 200k-character strings quickly", () => {
    const started = performance.now()
    const first = sanitizeErrorText(`${"a".repeat(200_000)}@`)
    const second = sanitizeErrorText("a1@".repeat(70_000))
    const third = sanitizeErrorText(`${"Key (a)=(".repeat(20_000)}`)
    expect(performance.now() - started).toBeLessThan(250)
    for (const text of [first, second, third]) expect(text.length).toBeLessThanOrEqual(512)
  })
})

describe("credential URLs and query secrets", () => {
  it("redacts userinfo in any scheme and credential-shaped query parameters with the Community floor", () => {
    const cache = credentialUrl({ scheme: "redis", password: "Rd9-pw77", host: "cache", port: 6379 })
    const database = credentialUrl({ scheme: "postgres", user: "u", password: "p4ss", host: "db", path: "/x" })
    const idp = credentialUrl({
      scheme: "https",
      user: "alice",
      password: "hunter2",
      host: "idp.example",
      path: "/cb?token=Zq9Lm2Np4x&next=home",
    })
    const text = sanitizeErrorText(`connect ${cache} then ${database} then ${idp}`)
    for (const leaked of ["Rd9-pw77", "u:p4ss@", "alice", "hunter2", "Zq9Lm2Np4x"]) {
      expect(text).not.toContain(leaked)
    }
    expect(text).toContain("next=home")
  })
})

describe("never throw", () => {
  it("falls back when a cause getter throws", () => {
    const error = new Error("outer")
    Object.defineProperty(error, "cause", {
      get() {
        throw new Error("getter exploded")
      },
    })
    expect(() => describeError(error, OPTIONS)).not.toThrow()
    expect(safeErrorLogFields(error, OPTIONS).error).toBeDefined()
  })

  it("falls back when Proxy traps throw", () => {
    const trap = () => {
      throw new Error("trap")
    }
    const hostile = new Proxy({}, { get: trap, has: trap, ownKeys: trap, getPrototypeOf: trap })
    expect(describeError(hostile, OPTIONS)).toEqual({ name: "UnserializableError" })
    expect(() => sanitizeErrorContext({ error: hostile, nested: { hostile } }, OPTIONS)).not.toThrow()
    expect(() => sanitizeErrorContext(hostile, OPTIONS)).not.toThrow()
  })
})

describe("invisible characters", () => {
  it("escapes bidi controls, zero-width characters and BOM", () => {
    const text = sanitizeErrorText("a​b‏c‮d⁦e⁩f﻿g")
    expect(text).not.toMatch(/[​-‏‪-‮⁠-⁩﻿]/)
    expect(text).toContain("\\u202e")
  })
})

describe("database messages", () => {
  it("strips quoted values after known Postgres message prefixes", () => {
    const text = sanitizeErrorText(
      'invalid input syntax for type uuid: "local:x" | invalid input value for enum agent_type: "Robot-77" | Key (label, owner)=(top secret, x) already exists. | Failing row contains (1, hush, now).',
    )
    for (const leaked of ["local:x", "Robot-77", "top secret", "hush"]) expect(text).not.toContain(leaked)
    expect(text).toContain("invalid input syntax for type uuid")
    expect(text).toContain("Key (label, owner)=")
  })

  it("keeps the sanitised message for SQLSTATE classes that never carry row values", () => {
    const missing = Object.assign(new Error('relation "archived_page" does not exist'), {
      name: "PostgresError",
      code: "42P01",
    })
    const wrapped = new DrizzleQueryError('select * from "archived_page"', [], missing)
    expect(describeError(wrapped, OPTIONS).message).toBe('relation "archived_page" does not exist')
    const dataError = Object.assign(new Error('invalid input syntax for type uuid: "x"'), {
      name: "PostgresError",
      code: "22P02",
    })
    expect(describeError(new Error("wrapper", { cause: dataError }), OPTIONS).message).toBeUndefined()
  })

  it("does not classify errno codes such as EPIPE or EPERM as database errors", () => {
    for (const code of ["EPIPE", "EPERM", "EBUSY"]) {
      const record = describeError(Object.assign(new Error(`write ${code}`), { code }), OPTIONS)
      expect(record.code).toBe(code)
      expect(record.message).toBe(`write ${code}`)
    }
  })
})

describe("short and high-entropy secrets without eating identifiers", () => {
  it("redacts short sk- keys and mixed-case digit runs, keeps snake_case identifiers", () => {
    const text = sanitizeErrorText(
      "key sk-abc12345 and Zx9QwErTy7UiOp3AsDfGhJk2 in enrollment_token_hash_unique_constraint_for_tenant_scope",
    )
    expect(text).not.toContain("sk-abc12345")
    expect(text).not.toContain("Zx9QwErTy7UiOp3AsDfGhJk2")
    expect(text).toContain("enrollment_token_hash_unique_constraint_for_tenant_scope")
  })
})

describe("non-Error throwables", () => {
  it("names plain objects NonErrorThrown and keeps only safe primitive fields", () => {
    const record = describeError(
      {
        name: "sk-live-abcdefghijklmnop",
        code: "ECONNRESET",
        status: 503,
        retryable: true,
        kind: "timeout",
        token: "t0k",
        note: EMAIL,
      },
      OPTIONS,
    )
    expect(record.name).toBe("NonErrorThrown")
    expect(record.code).toBe("ECONNRESET")
    expect(record.fields).toEqual({ status: 503, retryable: true, kind: "timeout" })
    expect(JSON.stringify(record)).not.toContain("sk-live")
  })

  it("rejects codes that look like secrets", () => {
    expect(describeError({ code: "AKIAABCDEFGHIJKLMNOP" }, OPTIONS).code).toBeUndefined()
  })
})
