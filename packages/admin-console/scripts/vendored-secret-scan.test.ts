import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { FILE_ALLOWLIST, TEST_CATEGORY_ALLOWLIST } from "@vindcom/platform-core/testing/secret-scan-corpus-allowlist"
import {
  allowlistMatcher,
  repositoryRoot,
  scanCorpus,
  communityCorpusFiles,
} from "@vindcom/platform-core/testing/secret-scan-corpus"
import { LEAK_CORPUS } from "@vindcom/platform-core/testing/secret-scan-leak-corpus"
import { MUST_KEEP, MUST_REDACT } from "@vindcom/platform-core/testing/secret-scan-cases"
import { SecretScan } from "./vendor/platform-core/security/secret-scan"

const ROOT = repositoryRoot(import.meta.dir)
const VENDOR_DIR = join(import.meta.dir, "vendor/platform-core/security")
const SOURCE_DIR = join(ROOT, "packages/platform-core/src/security")
const VENDORED_FILES = ["secret-scan.ts", "pan-detect.ts"]
const isAllowed = allowlistMatcher([...TEST_CATEGORY_ALLOWLIST, ...FILE_ALLOWLIST])

describe("vendored boot copy of SecretScan", () => {
  it("vendors exactly the platform-core secret-scan sources", () => {
    expect(readdirSync(VENDOR_DIR).sort()).toEqual([...VENDORED_FILES].sort())
  })

  for (const file of VENDORED_FILES) {
    it(`scripts/vendor/platform-core/security/${file} is byte-identical to the platform-core source`, () => {
      expect(readFileSync(join(VENDOR_DIR, file), "utf8")).toBe(readFileSync(join(SOURCE_DIR, file), "utf8"))
    })
  }

  it("reports zero findings in the repository corpus outside the reviewed allowlist", () => {
    const files = communityCorpusFiles(ROOT)
    expect(files.length).toBeGreaterThan(3_000)
    const findings = scanCorpus(
      ROOT,
      files,
      (text) => SecretScan.scan(text),
      (path) => isAllowed(path) !== undefined,
    )
    expect(findings.map((finding) => `${finding.file}:${finding.line}: [${finding.rule}] ${finding.excerpt}`)).toEqual(
      [],
    )
  }, 60_000)

  it("removes every whole secret from every leak-corpus case", () => {
    const leaks = [
      ...LEAK_CORPUS,
      ...MUST_REDACT.flatMap((entry) =>
        entry.leaks.map((secret) => ({ shape: "case-table", text: entry.text, secret })),
      ),
    ]
      .filter((entry) => SecretScan.redact(entry.text).text.includes(entry.secret))
      .map((entry) => `[${entry.shape}] ${entry.text.replaceAll("\n", "\\n")} -> leaked ${entry.secret}`)
    expect(leaks).toEqual([])
  })

  it("leaves every must-keep case unchanged", () => {
    expect(MUST_KEEP.filter((text) => SecretScan.redact(text).text !== text)).toEqual([])
  })
})
