import { afterEach, describe, expect, it, spyOn } from "bun:test"
import { randomBytes } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  createScratchDirSync,
  removeScratchDirSync,
  type ScratchDir,
} from "../../platform-core/src/testing/scratch-dir"
import { main } from "./cli"
import { parseTruffleHogReport, TruffleHogReportError, UNKNOWN_LOCATION } from "./trufflehog-report"
import { withTempEnv } from "./testing/temp-repo.test-support"

const cleanups: (() => void)[] = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

function scratch(): ScratchDir {
  const dir = createScratchDirSync("repo-guard-trufflehog")
  cleanups.push(() => removeScratchDirSync(dir))
  return dir
}

const COMMIT = "c".repeat(40)

function fakeValue(): string {
  return ["fake", randomBytes(24).toString("hex")].join("-")
}

function gitResult(file: string, line: number, verified: boolean, raw: string): string {
  return JSON.stringify({
    SourceMetadata: { Data: { Git: { commit: COMMIT, file, email: "dev <dev@example.com>", line } } },
    SourceName: "trufflehog - git",
    DetectorName: "AWS",
    DecoderName: "PLAIN",
    Verified: verified,
    VerificationError: verified ? undefined : "verification timed out",
    Raw: raw,
    RawV2: raw,
    Redacted: raw.slice(0, 6),
    ExtraData: { account: raw },
  })
}

function filesystemResult(file: string, line: number | undefined, verified: boolean, raw: string): string {
  return JSON.stringify({
    SourceMetadata: { Data: { Filesystem: line === undefined ? { file } : { file, line } } },
    DetectorName: "Github",
    Verified: verified,
    Raw: raw,
  })
}

describe("parseTruffleHogReport", () => {
  it("keeps the detector, file, line, commit and verification, and drops every value", () => {
    const raw = fakeValue()
    const findings = parseTruffleHogReport(`${gitResult("packages/a/src/x.ts", 4, true, raw)}\n`, null)
    expect(findings).toEqual([
      {
        scanner: "trufflehog",
        detector: "AWS",
        file: "packages/a/src/x.ts",
        line: 4,
        verified: true,
        commit: COMMIT,
      },
    ])
    expect(JSON.stringify(findings)).not.toContain(raw)
    expect(JSON.stringify(findings)).not.toContain(raw.slice(0, 6))
  })

  it("strips the container mount from filesystem results", () => {
    const report = [filesystemResult("/scan/packages/a/test/x.json", 2, false, fakeValue()), ""].join("\n")
    expect(parseTruffleHogReport(report, "/scan")).toEqual([
      {
        scanner: "trufflehog",
        detector: "Github",
        file: "packages/a/test/x.json",
        line: 2,
        verified: false,
        commit: null,
      },
    ])
  })

  it("fails closed on a filesystem result outside the mount", () => {
    const report = filesystemResult("/elsewhere/test/x.json", 2, false, fakeValue())
    expect(() => parseTruffleHogReport(report, "/scan")).toThrow(TruffleHogReportError)
  })

  it("records a missing line as null and a missing location as a non-test file", () => {
    const noLine = parseTruffleHogReport(filesystemResult("/scan/a.ts", undefined, false, fakeValue()), "/scan")
    expect(noLine[0]?.line).toBeNull()
    const noSource = parseTruffleHogReport(JSON.stringify({ DetectorName: "URI", Verified: false }), null)
    expect(noSource[0]?.file).toBe(UNKNOWN_LOCATION)
    const nullSource = parseTruffleHogReport(
      JSON.stringify({ SourceMetadata: null, DetectorName: "URI", Verified: false }),
      null,
    )
    expect(nullSource[0]?.file).toBe(UNKNOWN_LOCATION)
  })

  it("reads an empty report as no findings", () => {
    expect(parseTruffleHogReport("", null)).toEqual([])
    expect(parseTruffleHogReport("\n\r\n", null)).toEqual([])
  })

  it("fails closed without echoing a line that is not JSON", () => {
    const raw = fakeValue()
    expect(() => parseTruffleHogReport(`not json ${raw}`, null)).toThrow("line 1 of the TruffleHog report is not JSON")
    try {
      parseTruffleHogReport(`not json ${raw}`, null)
    } catch (error) {
      expect(String(error)).not.toContain(raw)
    }
  })

  it("fails closed without echoing a result of the wrong shape", () => {
    const raw = fakeValue()
    const bad = JSON.stringify({ DetectorName: "AWS", Verified: "yes", Raw: raw })
    expect(() => parseTruffleHogReport(`\n${bad}`, null)).toThrow(
      "line 2 of the TruffleHog report is not a TruffleHog result (Verified)",
    )
    try {
      parseTruffleHogReport(bad, null)
    } catch (error) {
      expect(String(error)).not.toContain(raw)
    }
  })
})

describe("guard trufflehog-report", () => {
  function run(report: string, extra: readonly string[] = []) {
    const dir = scratch().path
    const input = join(dir, "trufflehog.jsonl")
    const summary = join(dir, "summary.md")
    writeFileSync(input, report)
    const out: string[] = []
    const stdout = captureStdout(out)
    try {
      const code = withTempEnv({ GITHUB_STEP_SUMMARY: summary }, () =>
        main(["trufflehog-report", "--input", input, "--label", "TruffleHog, new commits", ...extra]),
      )
      return { code, out, summary }
    } finally {
      stdout.mockRestore()
    }
  }

  function captureStdout(out: string[]) {
    return spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      out.push(typeof chunk === "string" ? chunk : new TextDecoder().decode(chunk))
      return true
    })
  }

  it("reports unverified results in test files and passes", async () => {
    const raw = fakeValue()
    const { code, out, summary } = run(
      [
        gitResult("packages/a/src/x.test.ts", 7, false, raw),
        gitResult("packages/a/test/fixtures/k.json", 1, false, raw),
      ].join("\n"),
    )
    expect(await code).toBe(0)
    const text = out.join("")
    expect(text).toContain("::warning file=packages/a/src/x.test.ts,line=7,title=trufflehog AWS::")
    expect(text).not.toContain("::error")
    expect(text).not.toContain(raw)
    expect(readFileSync(summary, "utf8")).toContain("#### Reported only (test files)")
    expect(readFileSync(summary, "utf8")).not.toContain(raw)
  })

  it("fails on an unverified result in real code", async () => {
    const { code, out } = run(gitResult("packages/a/src/x.ts", 7, false, fakeValue()))
    expect(await code).toBe(1)
    expect(out.join("")).toContain("::error file=packages/a/src/x.ts,line=7")
  })

  it("fails on a verified result in a test file", async () => {
    const { code, out, summary } = run(gitResult("packages/a/src/x.test.ts", 7, true, fakeValue()))
    expect(await code).toBe(1)
    expect(out.join("")).toContain("::error file=packages/a/src/x.test.ts,line=7")
    expect(readFileSync(summary, "utf8")).toContain("#### Failing")
  })

  it("fails closed on a report it cannot read", async () => {
    const { code } = run("{")
    expect(await code).toBe(2)
    const missing = await main(["trufflehog-report", "--input", join(scratch().path, "absent.jsonl")])
    expect(missing).toBe(2)
    expect(await main(["trufflehog-report"])).toBe(2)
  })
})
