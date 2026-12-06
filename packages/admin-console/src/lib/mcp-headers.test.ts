import { describe, expect, it } from "bun:test"
import { hasAuthorizationHeader, normalizeMcpHeaders, parseMcpHeadersText } from "./mcp-headers"

const SAMPLE_JWT =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ0ZXN0LXVzZXIiLCJpc3MiOiJleGFtcGxlLnRlc3QiLCJhdWQiOiJtY3Atc2VydmVyLWFwaSIsImlhdCI6MTcwMDAwMDAwMH0.c3ludGhldGljLXRlc3Qtc2lnbmF0dXJl"

describe("mcp-headers", () => {
  it("parses header lines with colon separators", () => {
    expect(parseMcpHeadersText("Authorization: Bearer token123")).toEqual({
      Authorization: "Bearer token123",
    })
  })

  it("wraps a bare JWT as Authorization Bearer", () => {
    expect(parseMcpHeadersText(SAMPLE_JWT)).toEqual({
      Authorization: `Bearer ${SAMPLE_JWT}`,
    })
  })

  it("preserves Authorization Bearer prefix when token is pasted alone with bearer", () => {
    expect(parseMcpHeadersText(`Bearer ${SAMPLE_JWT}`)).toEqual({
      Authorization: `Bearer ${SAMPLE_JWT}`,
    })
  })

  it("normalizes Authorization values missing the Bearer prefix", () => {
    expect(
      normalizeMcpHeaders({
        Authorization: SAMPLE_JWT,
      }),
    ).toEqual({
      Authorization: `Bearer ${SAMPLE_JWT}`,
    })
  })

  it("detects missing authorization headers", () => {
    expect(hasAuthorizationHeader({})).toBe(false)
    expect(hasAuthorizationHeader({ Authorization: "Bearer " })).toBe(false)
    expect(hasAuthorizationHeader({ Authorization: `Bearer ${SAMPLE_JWT}` })).toBe(true)
  })
})
