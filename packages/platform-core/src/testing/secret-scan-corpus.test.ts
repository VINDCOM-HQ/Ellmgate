import { describe, expect, it } from "bun:test"
import { SecretScan } from "../security/secret-scan"
import { FILE_ALLOWLIST, TEST_CATEGORY_ALLOWLIST } from "./secret-scan-corpus-allowlist"
import {
  allowlistMatcher,
  isStaleAllowlistEntry,
  readCorpusText,
  repositoryRoot,
  scanCorpus,
  communityCorpusFiles,
  type Scanner,
} from "./secret-scan-corpus"
import { LEAK_CORPUS } from "./secret-scan-leak-corpus"
import { MUST_KEEP, MUST_REDACT } from "./secret-scan-cases"

const ROOT = repositoryRoot(import.meta.dir)
const FILES = communityCorpusFiles(ROOT)
const ALLOWLIST = [...TEST_CATEGORY_ALLOWLIST, ...FILE_ALLOWLIST]
const isAllowed = allowlistMatcher(ALLOWLIST)

const SCANNERS: readonly [string, Scanner, (text: string) => string][] = [
  ["SecretScan", (text) => SecretScan.scan(text), (text) => SecretScan.redact(text).text],
]

describe("false-positive corpus: the repository's own tracked source and config", () => {
  it("covers a meaningful corpus", () => {
    expect(FILES.length).toBeGreaterThan(3_000)
  })

  for (const [name, scan] of SCANNERS) {
    it(`${name} reports zero findings outside the reviewed allowlist`, () => {
      const findings = scanCorpus(ROOT, FILES, scan, (path) => isAllowed(path) !== undefined)
      expect(
        findings.map((finding) => `${finding.file}:${finding.line}: [${finding.rule}] ${finding.excerpt}`),
      ).toEqual([])
    }, 60_000)
  }

  it("keeps every per-file allowlist entry necessary (each still contains a finding)", () => {
    const stale = FILE_ALLOWLIST.filter((entry) => {
      const matches = allowlistMatcher([entry])
      const path = FILES.find((file) => matches(file) !== undefined) ?? entry.pattern
      const text = readCorpusText(ROOT, path)
      return isStaleAllowlistEntry(entry, text, (body) => SecretScan.scan(body).length)
    })
    expect(stale.map((entry) => entry.pattern)).toEqual([])
  })

  it("gives every allowlist entry a reason", () => {
    expect(ALLOWLIST.filter((entry) => entry.reason.trim().length < 20)).toEqual([])
  })
})

describe("leak corpus: real-world secret shapes", () => {
  for (const [name, , redact] of SCANNERS) {
    it(`${name} removes every whole secret from every case`, () => {
      const leaks = [
        ...LEAK_CORPUS,
        ...MUST_REDACT.flatMap((entry) =>
          entry.leaks.map((secret) => ({ shape: "case-table", text: entry.text, secret })),
        ),
      ]
        .filter((entry) => redact(entry.text).includes(entry.secret))
        .map((entry) => `[${entry.shape}] ${entry.text.replaceAll("\n", "\\n")} -> leaked ${entry.secret}`)
      expect(leaks).toEqual([])
    })

    it(`${name} leaves every must-keep case unchanged`, () => {
      expect(MUST_KEEP.filter((text) => redact(text) !== text)).toEqual([])
    })
  }
})

describe("edition-aware allowlist entries", () => {
  const reason = "synthetic fixture credentials in an inline test block"
  const none = () => 0
  const one = () => 1

  it("keeps an Enterprise-only entry whose file is absent from a Community tree", () => {
    expect(isStaleAllowlistEntry({ pattern: "absent.rs", reason, enterpriseOnly: true }, undefined, none)).toBe(false)
  })

  it("reports a Community entry whose file is absent", () => {
    expect(isStaleAllowlistEntry({ pattern: "absent.rs", reason }, undefined, none)).toBe(true)
  })

  it("reports an Enterprise-only entry whose present file no longer needs it", () => {
    expect(isStaleAllowlistEntry({ pattern: "present.rs", reason, enterpriseOnly: true }, "clean", none)).toBe(true)
    expect(isStaleAllowlistEntry({ pattern: "present.rs", reason, enterpriseOnly: true }, "secret", one)).toBe(false)
  })
})
