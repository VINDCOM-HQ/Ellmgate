import { describe, expect, test } from "bun:test"
import {
  MCP_ANNOTATION_TRUST_DEFAULT,
  McpAnnotationTrustSchema,
  parseMcpAnnotationTrust,
  resolveMcpToolSeverity,
} from "./mcp-tool-severity"

const NO_HINTS = { severityOverride: null, readOnlyHint: null, destructiveHint: null }

describe("annotation trust", () => {
  test("untrusted is the default and the only reading of an unknown value", () => {
    expect(MCP_ANNOTATION_TRUST_DEFAULT).toBe("untrusted")
    expect(parseMcpAnnotationTrust("trusted")).toBe("trusted")
    expect(parseMcpAnnotationTrust("untrusted")).toBe("untrusted")
    expect(parseMcpAnnotationTrust("TRUSTED")).toBe("untrusted")
    expect(parseMcpAnnotationTrust(null)).toBe("untrusted")
    expect(parseMcpAnnotationTrust(undefined)).toBe("untrusted")
    expect(McpAnnotationTrustSchema.safeParse("sometimes").success).toBe(false)
  })
})

describe("resolveMcpToolSeverity for an untrusted server", () => {
  test("a read only hint cannot lower the risk below destructive", () => {
    expect(resolveMcpToolSeverity({ ...NO_HINTS, readOnlyHint: true }, "untrusted")).toEqual({
      severity: "destructive",
      reason: "annotations_untrusted",
    })
  })

  test("a not destructive hint cannot lower the risk below destructive", () => {
    expect(resolveMcpToolSeverity({ ...NO_HINTS, destructiveHint: false }, "untrusted")).toEqual({
      severity: "destructive",
      reason: "annotations_untrusted",
    })
  })

  test("no hints at all read as destructive, the specification default", () => {
    expect(resolveMcpToolSeverity(NO_HINTS, "untrusted")).toEqual({
      severity: "destructive",
      reason: "annotations_untrusted",
    })
  })

  test("an administrator override still decides", () => {
    for (const severityOverride of ["read", "unknown", "destructive", "forced"] as const) {
      expect(resolveMcpToolSeverity({ ...NO_HINTS, readOnlyHint: true, severityOverride }, "untrusted")).toEqual({
        severity: severityOverride,
        reason: "admin_override",
      })
    }
  })

  test("an unrecognised trust value is treated as untrusted", () => {
    expect(resolveMcpToolSeverity({ ...NO_HINTS, readOnlyHint: true }, parseMcpAnnotationTrust("yes"))).toEqual({
      severity: "destructive",
      reason: "annotations_untrusted",
    })
  })
})

describe("resolveMcpToolSeverity for a trusted server", () => {
  test("a read only hint is honoured", () => {
    expect(resolveMcpToolSeverity({ ...NO_HINTS, readOnlyHint: true }, "trusted")).toEqual({
      severity: "read",
      reason: "annotation_read_only",
    })
  })

  test("a not destructive hint is honoured as an unknown risk", () => {
    expect(resolveMcpToolSeverity({ ...NO_HINTS, destructiveHint: false }, "trusted")).toEqual({
      severity: "unknown",
      reason: "annotation_not_destructive",
    })
  })

  test("a destructive hint, or none, is destructive", () => {
    expect(resolveMcpToolSeverity({ ...NO_HINTS, destructiveHint: true }, "trusted")).toEqual({
      severity: "destructive",
      reason: "annotation_destructive",
    })
    expect(resolveMcpToolSeverity(NO_HINTS, "trusted")).toEqual({
      severity: "destructive",
      reason: "annotation_destructive",
    })
  })

  test("read only wins over a contradictory destructive hint, as before", () => {
    expect(resolveMcpToolSeverity({ ...NO_HINTS, readOnlyHint: true, destructiveHint: true }, "trusted")).toEqual({
      severity: "read",
      reason: "annotation_read_only",
    })
  })

  test("an administrator override wins over the hints", () => {
    expect(resolveMcpToolSeverity({ ...NO_HINTS, readOnlyHint: true, severityOverride: "forced" }, "trusted")).toEqual({
      severity: "forced",
      reason: "admin_override",
    })
  })
})
