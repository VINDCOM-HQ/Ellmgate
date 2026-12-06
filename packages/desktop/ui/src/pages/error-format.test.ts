import { describe, expect, test } from "bun:test"
import { describeInitError, formatErrorChain, isInitError, safeJson, type Translator } from "./error-format"

const t = ((key: string, params?: Record<string, unknown>) =>
  params ? `${key}${JSON.stringify(params)}` : key) as unknown as Translator

const RULE = "─".repeat(40)

describe("safeJson", () => {
  test("handles bigint and circular references", () => {
    const loop: Record<string, unknown> = { n: BigInt(5) }
    loop.self = loop
    expect(safeJson(loop)).toBe('{\n  "n": "5",\n  "self": "[Circular]"\n}')
    expect(safeJson(undefined)).toBe("undefined")
  })
})

describe("isInitError", () => {
  test("requires a name and object data", () => {
    expect(isInitError({ name: "X", data: {} })).toBe(true)
    expect(isInitError({ name: "X", data: "nope" })).toBe(false)
    expect(isInitError(null)).toBe(false)
  })
})

describe("describeInitError", () => {
  test("uses the message or the raw data", () => {
    expect(describeInitError({ name: "Other", data: { message: "plain" } })).toBe("plain")
    expect(describeInitError({ name: "UnknownError", data: { code: 1 } })).toBe('{\n  "code": 1\n}')
  })
})

describe("formatErrorChain", () => {
  test("reports an unknown error for empty input", () => {
    expect(formatErrorChain(undefined, t)).toBe("errors.unknown")
  })

  test("prints init errors with their name", () => {
    expect(formatErrorChain({ name: "StartupError", data: { message: "engine stopped" } }, t)).toBe(
      "StartupError\nengine stopped",
    )
  })

  test("prints an error header when there is no stack", () => {
    const error = new Error("boom")
    error.stack = undefined
    expect(formatErrorChain(error, t)).toBe("Error: boom")
  })

  test("follows causes and drops a repeated message", () => {
    const error = new Error("outer", { cause: "outer" })
    error.stack = undefined
    expect(formatErrorChain(error, t)).toBe("Error: outer")
  })

  test("labels distinct causes with a divider", () => {
    const error = new Error("outer", { cause: "inner" })
    error.stack = undefined
    expect(formatErrorChain(error, t)).toBe(`Error: outer\n\n\n${RULE}\nerrors.cause\ninner`)
  })

  test("keeps only the trace of a cause that repeats its parent", () => {
    const inner = new Error("same")
    inner.stack = "Error: same\n    at frame"
    const outer = new Error("same", { cause: inner })
    outer.stack = undefined
    expect(formatErrorChain(outer, t)).toBe(`Error: same\n\n\n${RULE}\nerrors.cause\nat frame`)
  })

  test("prefixes a stack that lacks the header", () => {
    const error = new Error("boom")
    error.stack = "at frame"
    expect(formatErrorChain(error, t)).toBe("Error: boom\nat frame")
  })

  test("serialises other values", () => {
    expect(formatErrorChain({ odd: true }, t)).toBe('{\n  "odd": true\n}')
  })
})
