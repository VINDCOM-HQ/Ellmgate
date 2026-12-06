import { describe, expect, it } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { assertIfMatch, ifNoneMatchHolds, requireIfMatch } from "#lib/server/conditional-request.ts"

function requestWith(ifMatch?: string): Request {
  const headers: Record<string, string> = ifMatch === undefined ? {} : { "If-Match": ifMatch }
  return new Request("http://localhost/api/v1/resource", { method: "PUT", headers })
}

function refusal(run: () => unknown): ApiError {
  try {
    run()
  } catch (error) {
    if (error instanceof ApiError) return error
    throw error
  }
  throw new Error("expected a refusal")
}

describe("requireIfMatch", () => {
  it("answers 428 precondition_required when the header is missing", () => {
    const error = refusal(() => requireIfMatch(requestWith()))
    expect(error.status).toBe(428)
    expect(error.code).toBe("precondition_required")
  })

  it("answers 428 when the header is blank", () => {
    expect(refusal(() => requireIfMatch(requestWith("  "))).status).toBe(428)
  })

  it("answers 400 when the header is not a list of entity tags", () => {
    const error = refusal(() => requireIfMatch(requestWith("abc")))
    expect(error.status).toBe(400)
    expect(error.code).toBe("invalid_request")
  })

  it("reads a list of strong and weak entity tags", () => {
    expect(requireIfMatch(requestWith('"a1", W/"b2" ,"c3"'))).toEqual({
      kind: "tags",
      tags: [
        { weak: false, opaque: '"a1"' },
        { weak: true, opaque: '"b2"' },
        { weak: false, opaque: '"c3"' },
      ],
    })
  })

  it("reads the wildcard", () => {
    expect(requireIfMatch(requestWith("*"))).toEqual({ kind: "any" })
  })
})

describe("assertIfMatch", () => {
  it("passes when one listed strong tag equals the current entity tag", () => {
    expect(() => assertIfMatch(requireIfMatch(requestWith('"old", "now"')), '"now"')).not.toThrow()
  })

  it("passes for the wildcard", () => {
    expect(() => assertIfMatch(requireIfMatch(requestWith("*")), '"now"')).not.toThrow()
  })

  it("answers 412 precondition_failed when no tag matches", () => {
    const error = refusal(() => assertIfMatch(requireIfMatch(requestWith('"old"')), '"now"'))
    expect(error.status).toBe(412)
    expect(error.code).toBe("precondition_failed")
  })

  it("uses strong comparison, so a weak tag never matches", () => {
    expect(refusal(() => assertIfMatch(requireIfMatch(requestWith('W/"now"')), '"now"')).status).toBe(412)
  })
})

function readWith(ifNoneMatch?: string): Request {
  const headers: Record<string, string> = ifNoneMatch === undefined ? {} : { "If-None-Match": ifNoneMatch }
  return new Request("http://localhost/api/v1/resource", { method: "GET", headers })
}

describe("ifNoneMatchHolds", () => {
  it("holds for the exact current entity tag", () => {
    expect(ifNoneMatchHolds(readWith('"now"'), '"now"')).toBe(true)
  })

  it("uses weak comparison, so a weak tag with the same opaque value holds", () => {
    expect(ifNoneMatchHolds(readWith('W/"now"'), '"now"')).toBe(true)
    expect(ifNoneMatchHolds(readWith('"now"'), 'W/"now"')).toBe(true)
  })

  it("holds when any tag in a list matches", () => {
    expect(ifNoneMatchHolds(readWith('"old" , W/"older","now"'), '"now"')).toBe(true)
  })

  it("holds for the wildcard", () => {
    expect(ifNoneMatchHolds(readWith("*"), '"now"')).toBe(true)
  })

  it("does not hold for a stale tag, a missing header or a blank header", () => {
    expect(ifNoneMatchHolds(readWith('"old", W/"older"'), '"now"')).toBe(false)
    expect(ifNoneMatchHolds(readWith(), '"now"')).toBe(false)
    expect(ifNoneMatchHolds(readWith("  "), '"now"')).toBe(false)
  })

  it("ignores a malformed header, so the full representation is sent", () => {
    expect(ifNoneMatchHolds(readWith("now"), '"now"')).toBe(false)
    expect(ifNoneMatchHolds(readWith('"now", junk'), '"now"')).toBe(false)
    expect(ifNoneMatchHolds(readWith(`${'"x", '.repeat(300)}"now"`), '"now"')).toBe(false)
  })

  it("never holds against a current tag that is not an entity tag", () => {
    expect(ifNoneMatchHolds(readWith("now"), "now")).toBe(false)
  })
})
