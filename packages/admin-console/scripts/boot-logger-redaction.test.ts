import { describe, expect, it } from "bun:test"
import { formatBootLogLine } from "./boot-logger"
import { describeErrorRecord, sanitizeErrorText, sanitizeLogContext } from "./log-safety"

const OPTIONS = { includeStack: false }

describe("boot logger sensitive keys and baseline secrets", () => {
  it("blanks values under sensitive keys at any depth and keeps numeric token counts", () => {
    const line = formatBootLogLine("info", "boot", {
      password: "hunter2",
      nested: { apiKey: "k-123", client_secret: "cs", authorization: "Basic abc", cookie: "sid=1" },
      list: [{ token: "t0k" }],
      prompt_tokens: 12,
    })
    for (const leaked of ["hunter2", "k-123", '"cs"', "Basic abc", "sid=1", "t0k"]) expect(line).not.toContain(leaked)
    expect(JSON.parse(line)).toMatchObject({ prompt_tokens: 12, password: "[REDACTED]" })
  })

  it("redacts provider credentials in free text without platform-core", () => {
    const samples = [
      "AKIAABCDEFGHIJKLMNOP",
      "ASIAABCDEFGHIJKLMNOP",
      `ghp_${"a".repeat(36)}`,
      `github_pat_${"b".repeat(40)}`,
      "glpat-abcdefghijklmnopqrst",
      "xoxb-1234567890-abcdef",
      `AIza${"c".repeat(35)}`,
      "sk_live_abcdefghijklmnop",
      "-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----",
    ]
    for (const sample of samples) {
      const line = formatBootLogLine("info", `value ${sample} end`, { detail: `x ${sample} y`, note: sample })
      expect(line).not.toContain(sample.slice(0, 14))
    }
  })
})

describe("JSON-style secret pairs", () => {
  it("redacts quoted password, secret and token values in JSON or YAML style", () => {
    const text = sanitizeErrorText(
      [
        `{"password":"hunter2!x","token":"t9Zq2Lm4","client_secret":"s3Lm2Np7"}`,
        "password: 'pw7-Lm2Np'",
        'secret: "x9Kp4Lm2"',
      ].join("\n"),
    )
    for (const leaked of ["hunter2!x", "t9Zq2Lm4", "s3Lm2Np7", "pw7-Lm2Np", "x9Kp4Lm2"]) {
      expect(text).not.toContain(leaked)
    }
    expect(text).toContain('"password"')
  })

  it("keeps code-like assignments and type annotations readable", () => {
    expect(sanitizeErrorText("const password = await hash(input)")).toBe("const password = await hash(input)")
    expect(sanitizeErrorText("password: string")).toBe("password: string")
  })
})

describe("nested parentheses in Postgres values", () => {
  it("redacts the whole balanced value", () => {
    const text = sanitizeErrorText(
      "Key (x)=(((secret))) already exists. | Failing row contains (1, (nested (deep)), hush).",
    )
    expect(text).not.toContain("secret")
    expect(text).not.toContain("deep")
    expect(text).not.toContain("hush")
    expect(text).toContain("Key (x)=([VALUE REDACTED]) already exists.")
  })

  it("stays bounded on unbalanced hostile input", () => {
    const started = performance.now()
    const text = sanitizeErrorText(`Key (a)=(${"(".repeat(4000)}`)
    expect(performance.now() - started).toBeLessThan(100)
    expect(text).not.toContain("((((")
  })
})

describe("smaller leaks", () => {
  it("redacts userinfo up to the last @ before the host", () => {
    const text = sanitizeErrorText("connect https://user:p@ss@w0rd@idp.example/cb now")
    expect(text).not.toContain("w0rd")
    expect(text).not.toContain("ss@")
    expect(text).toContain("@idp.example")
  })

  it("runs error and cause names through the redactors", () => {
    const named = Object.assign(new Error("x"), { name: "AKIAABCDEFGHIJKLMNOP" })
    const wrapped = new Error("outer", { cause: named })
    const record = describeErrorRecord(wrapped, OPTIONS)
    expect(JSON.stringify(record)).not.toContain("AKIA")
    expect(describeErrorRecord(named, OPTIONS).name).toBe("Error")
  })

  it("strips literals from kept value-free SQLSTATE messages", () => {
    const syntax = Object.assign(new Error(`syntax error at or near "'hunter2'"`), {
      name: "PostgresError",
      code: "42601",
    })
    const missing = Object.assign(new Error(`relation "archived_page" does not exist`), {
      name: "PostgresError",
      code: "42P01",
    })
    const literal = Object.assign(new Error(`column "pw" default 'hunter2' invalid`), {
      name: "PostgresError",
      code: "42804",
    })
    expect(describeErrorRecord(syntax, OPTIONS).message).not.toContain("hunter2")
    expect(describeErrorRecord(literal, OPTIONS).message).not.toContain("hunter2")
    expect(describeErrorRecord(missing, OPTIONS).message).toBe('relation "archived_page" does not exist')
  })
})

describe("robustness", () => {
  it("never runs getters beyond the per-object key cap", () => {
    let reads = 0
    const wide = Object.defineProperties(
      {},
      Object.fromEntries(
        Array.from({ length: 5_000 }, (_, index) => [
          `k${index}`,
          {
            enumerable: true,
            get() {
              reads += 1
              return index
            },
          },
        ]),
      ),
    )
    sanitizeLogContext({ wide }, OPTIONS)
    expect(reads).toBeLessThanOrEqual(64)
  })

  it("escapes bidi and zero-width characters in plain context strings on the server path", () => {
    const sanitised = sanitizeLogContext({ label: "a‮b​c", nested: { note: "x⁦y" } }, OPTIONS)
    expect(JSON.stringify(sanitised)).not.toMatch(/[​-‏‪-‮⁠-⁩]/)
    expect(sanitised?.label).toBe("a\\u202eb\\u200bc")
  })
})
