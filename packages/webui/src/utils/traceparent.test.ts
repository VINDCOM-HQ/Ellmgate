import { describe, expect, test } from "bun:test"
import { isValidTraceparent, newTraceparent, traceIdOf } from "./traceparent"

describe("traceparent", () => {
  test("generates a valid W3C version 00 header with the sampled flag", () => {
    const value = newTraceparent()
    expect(value).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/)
    expect(isValidTraceparent(value)).toBe(true)
  })

  test("generates a fresh trace id per request", () => {
    expect(traceIdOf(newTraceparent())).not.toBe(traceIdOf(newTraceparent()))
  })

  test("rejects malformed and all-zero values", () => {
    expect(isValidTraceparent("00-00000000000000000000000000000000-00f067aa0ba902b7-01")).toBe(false)
    expect(isValidTraceparent("00-4bf92f3577b34da6a3ce929d0e0e4736-0000000000000000-01")).toBe(false)
    expect(isValidTraceparent("01-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01")).toBe(false)
    expect(isValidTraceparent("00-4BF92F3577B34DA6A3CE929D0E0E4736-00f067aa0ba902b7-01")).toBe(false)
    expect(isValidTraceparent("00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01")).toBe(true)
  })
})
