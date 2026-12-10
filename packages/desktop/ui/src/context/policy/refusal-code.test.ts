import { describe, expect, test } from "bun:test"
import { recordedExchange } from "@ellmgate-ai/sdk/testing"
import { refusalCode } from "./refusal-code"

describe("refusalCode", () => {
  test("reads the code of a recorded engine refusal", () => {
    expect(refusalCode(recordedExchange("stopBackgroundProcess", "not-found").response.body)).toBe("not_found")
  })

  test("returns nothing for values that are not an error envelope", () => {
    expect(refusalCode(undefined)).toBeUndefined()
    expect(refusalCode(new Error("x"))).toBeUndefined()
    expect(refusalCode({ error: { code: 7 } })).toBeUndefined()
  })
})
