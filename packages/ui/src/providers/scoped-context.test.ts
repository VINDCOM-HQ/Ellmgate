import { describe, expect, test } from "bun:test"
import { fillTemplate } from "./kit-strings"
import { createRoot } from "solid-js"
import { defineScopedContext, readinessOf } from "./scoped-context"

describe("readinessOf", () => {
  test("plain values are ready", () => {
    expect(readinessOf(undefined)).toBe(true)
    expect(readinessOf("x")).toBe(true)
    expect(readinessOf({})).toBe(true)
  })

  test("reads a ready flag or accessor", () => {
    expect(readinessOf({ ready: false })).toBe(false)
    expect(readinessOf({ ready: () => true })).toBe(true)
    expect(readinessOf({ ready: () => 0 })).toBe(false)
  })
})

describe("fillTemplate", () => {
  test("fills named placeholders and blanks missing ones", () => {
    expect(fillTemplate("{{ count }} of {{total}} {{missing}}", { count: 2, total: 5 })).toBe("2 of 5 ")
  })

  test("returns the template untouched without params", () => {
    expect(fillTemplate("{{x}}")).toBe("{{x}}")
  })
})

describe("defineScopedContext", () => {
  const scope = defineScopedContext({ label: "Sample", build: () => ({ value: 1 }) })

  test("use outside a provider names the context", () => {
    expect(() => createRoot(() => scope.use())).toThrow("Sample is only available inside its provider")
  })

  test("useMaybe outside a provider is undefined", () => {
    expect(createRoot(() => scope.useMaybe())).toBeUndefined()
  })
})
