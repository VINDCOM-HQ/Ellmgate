import { describe, expect, it } from "bun:test"
import { domainHash } from "../hash"
import type { PackManifest } from "../manifest"
import { parsePublicSuffixList } from "../psl"
import { parseSafetyNet } from "../safety-net"
import {
  CHURN_LIMIT,
  churnGate,
  churnOf,
  churnReports,
  emptyCategoryGate,
  publicSuffixGate,
  safetyNetGate,
} from "./gates"

const psl = parsePublicSuffixList(["com", "xxx", "// ===BEGIN PRIVATE DOMAINS===", "s3.hosting.test"].join("\n"))

function manifest(entryCount: number, adult: number): PackManifest {
  return {
    format: 1,
    version: "2026.01.01-1",
    createdAt: "2026-01-01T00:00:00.000Z",
    sha256: "0".repeat(64),
    entryCount,
    categories: [{ id: "adult", label: "Adult content", count: adult, limited: false }],
    sources: [],
  }
}

describe("safety net gate", () => {
  const safetyNet = parseSafetyNet("github.com\n")

  it("fails when a plaintext entry is equal to or under a safety net domain", () => {
    const failures = safetyNetGate([], new Map([["x.github.com", { mask: 1, exact: false }]]), safetyNet)
    expect(failures.map((failure) => failure.gate)).toEqual(["safety-net"])
  })

  it("fails when a hashed entry equals a safety net domain", () => {
    const failures = safetyNetGate(
      [{ hash: domainHash("github.com"), categories: 1, exact: false }],
      new Map(),
      safetyNet,
    )
    expect(failures).toHaveLength(1)
  })

  it("passes a clean pack", () => {
    expect(
      safetyNetGate([{ hash: domainHash("evil.test"), categories: 1, exact: false }], new Map(), safetyNet),
    ).toEqual([])
  })
})

describe("public suffix gate", () => {
  it("fails on private-section parents and public suffixes but allows TLD rules", () => {
    const entries = ["hosting.test", "com", "xxx"].map((domain) => ({
      hash: domainHash(domain),
      categories: 1,
      exact: false,
    }))
    const failures = publicSuffixGate(entries, psl, new Set(["xxx"]))
    expect(failures.map((failure) => failure.message).sort()).toEqual([
      "the pack contains the PSL private-section parent hosting.test",
      "the pack contains the public suffix com",
    ])
  })
})

describe("churn gate", () => {
  it("computes relative churn", () => {
    expect(churnOf(100, 116)).toBeCloseTo(0.16)
    expect(churnOf(0, 0)).toBe(0)
    expect(churnOf(0, 5)).toBe(1)
  })

  it("fails above the limit unless explicitly allowed", () => {
    const previous = manifest(1000, 800)
    const reports = churnReports(previous, new Map([["adult", 600]]), 1000)
    expect(churnGate(previous, reports, false).map((failure) => failure.message)).toEqual([
      "adult changed by 25.0% (800 -> 600); review and pass --allow-churn",
    ])
    expect(churnGate(previous, reports, true)).toEqual([])
  })

  it("passes changes within the limit", () => {
    const previous = manifest(1000, 800)
    const next = Math.floor(800 * (1 + CHURN_LIMIT))
    expect(churnGate(previous, churnReports(previous, new Map([["adult", next]]), 1000), false)).toEqual([])
  })

  it("requires the explicit flag for the first build", () => {
    expect(churnGate(null, [], false)).toHaveLength(1)
    expect(churnGate(null, [], true)).toEqual([])
  })
})

describe("empty category gate", () => {
  it("fails for a category with no entries", () => {
    expect(
      emptyCategoryGate(
        new Map([
          ["adult", 1],
          ["drugs", 0],
        ]),
      ),
    ).toHaveLength(1)
  })
})
