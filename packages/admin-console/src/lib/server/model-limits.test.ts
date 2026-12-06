import { describe, expect, test } from "bun:test"
import { FALLBACK_GATEWAY_MODEL_LIMIT, modelLimitsDigestInput, toModelLimit, withModelLimit } from "./model-limits"

const entry = { providerId: "openai", modelId: "gpt-test", providerConfig: {}, modelOptions: {} }

describe("toModelLimit", () => {
  test("returns the catalogue context and output for a catalogued model", () => {
    expect(toModelLimit({ limit: { context: 8192, output: 2048 } })).toEqual({ context: 8192, output: 2048 })
  })

  test("keeps an explicit input limit", () => {
    expect(toModelLimit({ limit: { context: 400000, input: 272000, output: 128000 } })).toEqual({
      context: 400000,
      output: 128000,
      input: 272000,
    })
  })

  test("returns undefined for an unknown model", () => {
    expect(toModelLimit(null)).toBeUndefined()
    expect(toModelLimit(undefined)).toBeUndefined()
    expect(toModelLimit({})).toBeUndefined()
  })

  test("rejects malformed catalogue limits rather than forwarding them", () => {
    expect(toModelLimit({ limit: { context: 0, output: 10 } })).toBeUndefined()
    expect(toModelLimit({ limit: { context: "8192", output: 10 } })).toBeUndefined()
    expect(toModelLimit({ limit: { context: 8192.5, output: 10 } })).toBeUndefined()
    expect(toModelLimit({ limit: { output: 10 } })).toBeUndefined()
  })

  test("drops unknown keys from the catalogue limit", () => {
    expect(toModelLimit({ limit: { context: 8192, output: 2048, extra: 1 } })).toEqual({ context: 8192, output: 2048 })
  })
})

describe("withModelLimit", () => {
  test("adds the limit to a catalogued model entry without mutating it", () => {
    const result = withModelLimit(entry, { context: 8192, output: 2048 })
    expect(result).toEqual({ ...entry, limit: { context: 8192, output: 2048 } })
    expect(entry).not.toHaveProperty("limit")
  })

  test("omits the limit key entirely for an unknown model", () => {
    const result = withModelLimit(entry, undefined)
    expect(result).toEqual(entry)
    expect(Object.hasOwn(result, "limit")).toBe(false)
  })
})

describe("modelLimitsDigestInput", () => {
  test("is order independent and distinguishes limit values", () => {
    const a = { providerId: "openai", modelId: "a", limit: { context: 8192, output: 2048 } }
    const b = { providerId: "openai", modelId: "b", limit: undefined }
    expect(modelLimitsDigestInput([a, b])).toEqual(modelLimitsDigestInput([b, a]))
    expect(modelLimitsDigestInput([a])).not.toEqual(
      modelLimitsDigestInput([{ ...a, limit: { context: 16384, output: 2048 } }]),
    )
  })
})

describe("FALLBACK_GATEWAY_MODEL_LIMIT", () => {
  test("keeps the gateway catalogue default unchanged", () => {
    expect(FALLBACK_GATEWAY_MODEL_LIMIT).toEqual({ context: 128000, output: 8192 })
  })
})
