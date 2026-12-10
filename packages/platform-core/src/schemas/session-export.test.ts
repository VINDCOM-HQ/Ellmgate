import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { SessionExport } from "./session-export"
import { Jcs } from "../util/jcs"
import { ManagedConfigSections } from "../config/managed-config-v2-sections"
import manifest from "./session-export-fixtures/manifest.json"

const fixturesDir = join(import.meta.dir, "session-export-fixtures")

function readFixture(file: string): string {
  return readFileSync(join(fixturesDir, file), "utf8")
}

function validBundle(): SessionExport.Bundle {
  return SessionExport.Bundle.parse(JSON.parse(readFixture("valid/full.json")))
}

describe("session export v2 golden fixtures", () => {
  for (const entry of manifest.valid) {
    it(`parses ${entry.file} and reproduces its JCS bytes and digest`, async () => {
      const raw = readFixture(entry.file)
      const parsed = SessionExport.Bundle.parse(JSON.parse(raw))
      const { canonical, sha256 } = await Jcs.digest(parsed)
      expect(canonical).toBe(raw)
      expect(sha256).toBe(entry.sha256)
    })
  }

  for (const entry of manifest.invalid) {
    it(`rejects ${entry.file} (${entry.reason})`, () => {
      expect(SessionExport.Bundle.safeParse(JSON.parse(readFixture(entry.file))).success).toBe(false)
    })
  }
})

describe("session export v2 limits", () => {
  it("rejects tool output over 64 KiB measured in UTF-8 bytes", () => {
    const bundle = validBundle()
    const messages = bundle.messages.map((message, index) =>
      index === 1
        ? {
            ...message,
            parts: message.parts.map((part) => (part.type === "tool" ? { ...part, output: "é".repeat(32_769) } : part)),
          }
        : message,
    )
    expect(SessionExport.Bundle.safeParse({ ...bundle, messages }).success).toBe(false)
  })

  it("rejects tool input over 16 KiB", () => {
    const bundle = validBundle()
    const messages = bundle.messages.map((message) => ({
      ...message,
      parts: message.parts.map((part) => (part.type === "tool" ? { ...part, input: "x".repeat(16_385) } : part)),
    }))
    expect(SessionExport.Bundle.safeParse({ ...bundle, messages }).success).toBe(false)
  })

  it("rejects more than 5000 messages", () => {
    const bundle = validBundle()
    const message = { id: "m", role: "user" as const, createdAt: 1, parts: [] }
    const messages = Array.from({ length: 5001 }, (_, index) => ({ ...message, id: `m${index}` }))
    const stats = { ...bundle.stats, messages: 5001, parts: 0, toolCalls: 0, diffs: 0 }
    expect(SessionExport.Bundle.safeParse({ ...bundle, messages, stats }).success).toBe(false)
  })

  it("rejects more than 50000 parts across messages", () => {
    const bundle = validBundle()
    const parts = Array.from({ length: 10_001 }, () => ({ type: "text" as const, text: "" }))
    const messages = Array.from({ length: 5 }, (_, index) => ({
      id: `m${index}`,
      role: "user" as const,
      createdAt: 1,
      parts,
    }))
    const stats = { ...bundle.stats, messages: 5, parts: 50_005, toolCalls: 0, diffs: 0 }
    const result = SessionExport.Bundle.safeParse({ ...bundle, messages, stats })
    expect(result.success).toBe(false)
  })

  it("measures JSON depth without recursion", () => {
    const nest = (depth: number): unknown => (depth === 0 ? "leaf" : { child: nest(depth - 1) })
    expect(SessionExport.jsonDepth({ a: 1 })).toBe(1)
    expect(SessionExport.jsonDepth([[["x"]]])).toBe(3)
    expect(SessionExport.jsonDepth(nest(32))).toBe(32)
    expect(SessionExport.jsonDepth(nest(40))).toBeGreaterThan(SessionExport.LIMITS.maxDepth)
  })

  it("accepts only safe relative diff paths", () => {
    expect(SessionExport.isRelativeSafePath("src/a.ts")).toBe(true)
    expect(SessionExport.isRelativeSafePath("C:\\x")).toBe(false)
    expect(SessionExport.isRelativeSafePath("\\\\server\\share")).toBe(false)
    expect(SessionExport.isRelativeSafePath("a/../../b")).toBe(false)
    expect(SessionExport.isRelativeSafePath("a\nb")).toBe(false)
  })
})

describe("session export upload envelope and policy", () => {
  it("defaults purpose and access", () => {
    const parsed = SessionExport.UploadRequest.parse({ bundle: validBundle(), share: { audience: {} } })
    expect(parsed.share.purpose).toBe("colleague")
    expect(parsed.share.audience).toEqual({ users: [], roles: [], departments: [], access: "view" })
  })

  it("rejects unknown share keys", () => {
    expect(
      SessionExport.UploadRequest.safeParse({ bundle: validBundle(), share: { audience: {}, public: true } }).success,
    ).toBe(false)
  })

  it("offers recipients view access only", () => {
    const share = (access: string) =>
      SessionExport.UploadRequest.safeParse({ bundle: validBundle(), share: { audience: { access } } }).success
    expect(share("view")).toBe(true)
    expect(share("view_import")).toBe(false)
    expect(SessionExport.Policy.safeParse({ ...SessionExport.DEFAULT_POLICY, allowImport: true }).success).toBe(false)
  })

  it("ships a default policy that parses and keeps reasoning out", () => {
    expect(SessionExport.Policy.parse(SessionExport.DEFAULT_POLICY)).toEqual(SessionExport.DEFAULT_POLICY)
    expect(SessionExport.DEFAULT_POLICY.includeReasoning).toBe(false)
  })

  it("allows people to download their own chats by default", () => {
    expect(SessionExport.DEFAULT_POLICY.ownerCanDownload).toBe(true)
    expect(SessionExport.chatDownloadAllowed(SessionExport.DEFAULT_POLICY)).toBe(true)
  })

  it("reads a stored policy without the download setting as allowed", () => {
    const { ownerCanDownload: _dropped, ...older } = SessionExport.DEFAULT_POLICY
    const parsed = SessionExport.Policy.parse(older)
    expect(parsed.ownerCanDownload).toBeUndefined()
    expect(SessionExport.chatDownloadAllowed(parsed)).toBe(true)
  })

  it("forbids downloads only when the setting is off", () => {
    const off = SessionExport.Policy.parse({ ...SessionExport.DEFAULT_POLICY, ownerCanDownload: false })
    expect(SessionExport.chatDownloadAllowed(off)).toBe(false)
    expect(SessionExport.Policy.safeParse({ ...SessionExport.DEFAULT_POLICY, ownerCanDownload: "no" }).success).toBe(
      false,
    )
  })

  it("keeps the download setting out of the block sent to the apps", () => {
    const engine = SessionExport.enginePolicy({ ...SessionExport.DEFAULT_POLICY, ownerCanDownload: false })
    expect("ownerCanDownload" in engine).toBe(false)
    expect(ManagedConfigSections.SessionExports.safeParse(engine).success).toBe(true)
    expect(ManagedConfigSections.SessionExports.safeParse(SessionExport.DEFAULT_POLICY).success).toBe(false)
  })

  it("rejects a default TTL above the maximum and a bundle cap above 25 MiB", () => {
    expect(SessionExport.Policy.safeParse({ ...SessionExport.DEFAULT_POLICY, defaultTtlDays: 91 }).success).toBe(false)
    expect(
      SessionExport.Policy.safeParse({ ...SessionExport.DEFAULT_POLICY, maxBundleBytes: 26 * 1024 * 1024 }).success,
    ).toBe(false)
  })

  it("requires at least one patch field", () => {
    expect(SessionExport.PatchRequest.safeParse({}).success).toBe(false)
    expect(SessionExport.PatchRequest.safeParse({ tag: null }).success).toBe(true)
  })
})
