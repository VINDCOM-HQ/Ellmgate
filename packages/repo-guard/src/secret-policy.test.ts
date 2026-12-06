import { afterEach, describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  createScratchDirSync,
  removeScratchDirSync,
  type ScratchDir,
} from "../../platform-core/src/testing/scratch-dir"
import {
  annotation,
  applySecretPolicy,
  failsPolicy,
  policySummary,
  reportSecretPolicy,
  stepSummarySink,
  SUMMARY_ROW_LIMIT,
  type PolicyFinding,
} from "./secret-policy"

const cleanups: (() => void)[] = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

function scratch(): ScratchDir {
  const dir = createScratchDirSync("repo-guard-secret-policy")
  cleanups.push(() => removeScratchDirSync(dir))
  return dir
}

function finding(overrides: Partial<PolicyFinding>): PolicyFinding {
  return {
    scanner: "trufflehog",
    detector: "AWS",
    file: "packages/gateway/src/main.rs",
    line: 12,
    verified: false,
    commit: null,
    ...overrides,
  }
}

const TEST_FILE = "packages/admin-console/src/lib/server/session-store.test.ts"
const REAL_FILE = "packages/admin-console/src/lib/server/session-store.ts"

describe("the secret policy never loosens", () => {
  it("fails a verified secret in every file, test files included", () => {
    for (const file of [REAL_FILE, TEST_FILE, "packages/platform-core/test/fixtures/a.json"]) {
      expect(failsPolicy(finding({ file, verified: true }))).toBe(true)
    }
  })

  it("fails an unverified finding in real code", () => {
    for (const file of [REAL_FILE, "packages/sdk/js/src/testing/fake-engine.ts", "<no file reported>"]) {
      expect(failsPolicy(finding({ file, verified: false }))).toBe(true)
      expect(failsPolicy(finding({ file, verified: false, scanner: "gitleaks" }))).toBe(true)
    }
  })

  it("reports an unverified finding in a test file without failing", () => {
    expect(failsPolicy(finding({ file: TEST_FILE }))).toBe(false)
    expect(failsPolicy(finding({ file: TEST_FILE, scanner: "gitleaks" }))).toBe(false)
  })

  it("splits findings into failing and reported", () => {
    const verifiedInTest = finding({ file: TEST_FILE, verified: true })
    const unverifiedInTest = finding({ file: TEST_FILE })
    const unverifiedInCode = finding({ file: REAL_FILE })
    expect(applySecretPolicy([verifiedInTest, unverifiedInTest, unverifiedInCode])).toEqual({
      failing: [verifiedInTest, unverifiedInCode],
      reported: [unverifiedInTest],
    })
  })
})

describe("annotations", () => {
  it("writes an error for a failing finding and a warning for a reported one", () => {
    expect(annotation(finding({ file: REAL_FILE, verified: true }))).toBe(
      "::error file=packages/admin-console/src/lib/server/session-store.ts,line=12,title=trufflehog AWS::trufflehog AWS: verified secret: fails in every file (value not shown; owner decision, 2026-12-06)",
    )
    expect(annotation(finding({ file: TEST_FILE, scanner: "gitleaks", detector: "generic-api-key", line: 3 }))).toBe(
      "::warning file=packages/admin-console/src/lib/server/session-store.test.ts,line=3,title=gitleaks generic-api-key::gitleaks generic-api-key: unverified finding in a test file: reported only (value not shown; owner decision, 2026-12-06)",
    )
  })

  it("names a full commit by its short form and leaves out a missing line", () => {
    const text = annotation(finding({ commit: "a".repeat(40), line: null }))
    expect(text).toContain("in commit aaaaaaaaaaaa:")
    expect(text).not.toContain(",line=")
    expect(annotation(finding({ commit: "not-a-sha" }))).not.toContain("in commit")
  })

  it("escapes workflow command syntax so a file name cannot inject a command", () => {
    const text = annotation(finding({ file: "a,b:c%d\n::error::x/e.test.ts", detector: "X\r\nY", verified: true }))
    expect(text.split("\n")).toHaveLength(1)
    expect(text).toStartWith(
      "::error file=a%2Cb%3Ac%25d%0A%3A%3Aerror%3A%3Ax/e.test.ts,line=12,title=trufflehog X%0D%0AY::",
    )
  })
})

describe("summary", () => {
  it("lists failing and reported findings in separate tables with the decision", () => {
    const text = policySummary("TruffleHog, new commits", {
      failing: [finding({ file: REAL_FILE, verified: true, commit: "b".repeat(40) })],
      reported: [finding({ file: TEST_FILE, scanner: "gitleaks", detector: "generic-api-key", line: 3 })],
    })
    expect(text).toContain("### Secret scan: TruffleHog, new commits")
    expect(text).toContain("1 finding(s) fail the job, 1 finding(s) in test files are reported only")
    expect(text).toContain("owner decision, 2026-12-06")
    expect(text).toContain(
      "| trufflehog | AWS | verified | `packages/admin-console/src/lib/server/session-store.ts:12` | bbbbbbbbbbbb |",
    )
    expect(text).toContain("#### Reported only (test files)")
    expect(text).toContain(
      "| gitleaks | generic-api-key | unverified | `packages/admin-console/src/lib/server/session-store.test.ts:3` |  |",
    )
  })

  it("leaves out empty sections", () => {
    const text = policySummary("x", { failing: [], reported: [] })
    expect(text).toContain("0 finding(s) fail the job, 0 finding(s)")
    expect(text).not.toContain("####")
  })

  it("keeps table cells on one line and free of code and column breaks", () => {
    const text = policySummary("x", { failing: [finding({ file: "a|b`c\nd.ts" })], reported: [] })
    expect(text).toContain("`a\\|b'c d.ts:12`")
  })

  it("caps each table and says how many rows are hidden", () => {
    const many = Array.from({ length: SUMMARY_ROW_LIMIT + 3 }, (_, index) => finding({ line: index + 1 }))
    const text = policySummary("x", { failing: many, reported: [] })
    expect(text).toContain("3 more not shown")
    expect(text.split("\n").filter((line) => line.startsWith("| trufflehog"))).toHaveLength(SUMMARY_ROW_LIMIT)
  })
})

describe("reportSecretPolicy", () => {
  it("prints annotations, appends the step summary and fails only on failing findings", () => {
    const summary = join(scratch().path, "summary.md")
    const lines: string[] = []
    const sink = stepSummarySink({ GITHUB_STEP_SUMMARY: summary }, (text) => lines.push(text))
    expect(reportSecretPolicy("only tests", [finding({ file: TEST_FILE })], sink)).toBe(0)
    expect(reportSecretPolicy("real code", [finding({ file: REAL_FILE })], sink)).toBe(1)
    expect(lines.filter((line) => line.startsWith("::warning "))).toHaveLength(1)
    expect(lines.filter((line) => line.startsWith("::error "))).toHaveLength(1)
    expect(lines).toContain("secret policy (only tests): 0 failing, 1 reported only in test files")
    const written = readFileSync(summary, "utf8")
    expect(written).toContain("### Secret scan: only tests")
    expect(written).toContain("### Secret scan: real code")
  })

  it("passes with no findings and writes no summary outside Actions", () => {
    const lines: string[] = []
    const sink = stepSummarySink({}, (text) => lines.push(text))
    expect(sink.summaryPath).toBeNull()
    expect(reportSecretPolicy("empty", [], sink)).toBe(0)
    expect(lines).toEqual(["secret policy (empty): 0 failing, 0 reported only in test files"])
  })
})
