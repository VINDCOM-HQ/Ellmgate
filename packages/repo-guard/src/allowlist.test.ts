import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  createScratchDirSync,
  removeScratchDirSync,
  type ScratchDir,
} from "../../platform-core/src/testing/scratch-dir"
import { allowEntryMatches, expiredEntries, loadAllowlistDir, sha256Hex, type AllowEntry } from "./allowlist"
import { BaselineFileSchema, loadBaselineDir, mergeBaselines, tightenCounts } from "./baseline"
import { REPO_ROOT } from "./testing/helpers"
import type { Finding } from "./types"
import { PUBLIC_ALLOWLIST_DIR, PUBLIC_BASELINE_DIR } from "./workspace"

const scratches: ScratchDir[] = []

afterEach(() => {
  for (const scratch of scratches.splice(0)) removeScratchDirSync(scratch)
})

function dirWith(name: string, body: unknown): string {
  const scratch = createScratchDirSync("repo-guard-allow")
  scratches.push(scratch)
  const dir = join(scratch.path, "allowlist")
  mkdirSync(dir)
  writeFileSync(join(dir, name), JSON.stringify(body))
  return dir
}

const entry = {
  path: "packages/a/src/*.svelte",
  reason: "sanitised with DOMPurify in the same component",
  owner: "@VINDCOM-HQ/vindcom_eng",
  added: "2026-11-13",
}

const found: Finding = {
  rule: "banned-svelte",
  path: "packages/a/src/A.svelte",
  line: 3,
  message: "",
  match: "{@html clean}",
  display: "",
}

describe("allowlists", () => {
  it("loads valid entries and matches by glob, literal and hash", () => {
    const [loaded] = loadAllowlistDir(dirWith("banned-svelte.json", { rule: "banned-svelte", entries: [entry] }), "t")
    expect(loaded && allowEntryMatches(loaded, found)).toBe(true)
    const literal: AllowEntry = { ...(loaded as AllowEntry), match: { literal: "{@html other}" } }
    expect(allowEntryMatches(literal, found)).toBe(false)
    const hashed: AllowEntry = { ...(loaded as AllowEntry), match: { sha256: sha256Hex(found.match) } }
    expect(allowEntryMatches(hashed, found)).toBe(true)
  })

  it("rejects short reasons, missing owners and a mismatched file name", () => {
    expect(() =>
      loadAllowlistDir(dirWith("pii.json", { rule: "pii", entries: [{ ...entry, reason: "too short" }] }), "t"),
    ).toThrow("reason")
    expect(() =>
      loadAllowlistDir(dirWith("pii.json", { rule: "pii", entries: [{ ...entry, owner: "nobody" }] }), "t"),
    ).toThrow("owner")
    expect(() => loadAllowlistDir(dirWith("pii.json", { rule: "editions", entries: [entry] }), "t")).toThrow(
      "editions.json",
    )
  })

  it("reports expired entries", () => {
    const [loaded] = loadAllowlistDir(
      dirWith("pii.json", { rule: "pii", entries: [{ ...entry, expires: "2026-01-01" }] }),
      "t",
    )
    expect(expiredEntries(loaded ? [loaded] : [], "2026-11-13")).toHaveLength(1)
    expect(expiredEntries(loaded ? [loaded] : [], "2025-12-31")).toHaveLength(0)
  })

  it("scopes a banned-rust unsafe entry to its file, line range and literal", () => {
    const unsafeEntry = {
      path: "packages/a/src/ffi.rs",
      match: { literal: "let status = unsafe {" },
      lines: { from: 10, to: 12 },
      reason: "Win32 FFI call with a stack buffer whose size is passed alongside the pointer",
      owner: "@VINDCOM-HQ/vindcom_eng",
      added: "2026-11-16",
    }
    const [loaded] = loadAllowlistDir(dirWith("banned-rust.json", { rule: "banned-rust", entries: [unsafeEntry] }), "t")
    const unsafeFinding: Finding = {
      rule: "banned-rust",
      path: "packages/a/src/ffi.rs",
      line: 11,
      message: "unsafe needs a reviewed allowlist entry",
      match: "let status = unsafe {",
      display: "",
    }
    expect(loaded && allowEntryMatches(loaded, unsafeFinding)).toBe(true)
    expect(loaded && allowEntryMatches(loaded, { ...unsafeFinding, line: 13 })).toBe(false)
    expect(loaded && allowEntryMatches(loaded, { ...unsafeFinding, line: 9 })).toBe(false)
    expect(loaded && allowEntryMatches(loaded, { ...unsafeFinding, path: "packages/a/src/other.rs" })).toBe(false)
    expect(loaded && allowEntryMatches(loaded, { ...unsafeFinding, match: "unsafe { other() }" })).toBe(false)
  })

  it("rejects an inverted or zero line range", () => {
    const ranged = (lines: unknown) =>
      loadAllowlistDir(dirWith("banned-rust.json", { rule: "banned-rust", entries: [{ ...entry, lines }] }), "t")
    expect(() => ranged({ from: 5, to: 4 })).toThrow("from must not be after to")
    expect(() => ranged({ from: 0, to: 4 })).toThrow("lines")
  })

  it("keeps the committed allowlists and baselines valid", () => {
    expect(() => loadAllowlistDir(join(REPO_ROOT, PUBLIC_ALLOWLIST_DIR), PUBLIC_ALLOWLIST_DIR)).not.toThrow()
    expect(() => loadBaselineDir(join(REPO_ROOT, PUBLIC_BASELINE_DIR), PUBLIC_BASELINE_DIR)).not.toThrow()
  })
})

describe("baselines", () => {
  it("validates counts and merges files", () => {
    expect(
      BaselineFileSchema.safeParse({ rule: "pii", reason: "legacy debt baseline", counts: { a: 0 } }).success,
    ).toBe(false)
    const merged = mergeBaselines([{ rule: "pii", reason: "legacy debt baseline", counts: { a: 2 } }])
    expect(merged.get("pii")?.get("a")).toBe(2)
  })

  it("only ever lowers counts when tightening", () => {
    const current = mergeBaselines([{ rule: "pii", reason: "legacy debt baseline", counts: { a: 3, b: 2 } }])
    const observed = new Map([
      [
        "pii" as const,
        new Map([
          ["a", 1],
          ["b", 5],
          ["c", 4],
        ]),
      ],
    ])
    const tightened = tightenCounts(current, observed).get("pii")
    expect(Object.fromEntries(tightened ?? [])).toEqual({ a: 1, b: 2 })
  })
})
