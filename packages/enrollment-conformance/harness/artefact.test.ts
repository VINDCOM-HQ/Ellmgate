import { afterEach, describe, expect, it } from "bun:test"
import { mkdirSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { createScratchDirSync, removeScratchDirSync, type ScratchDir } from "@vindcom/platform-core/testing/scratch-dir"
import { Artefact, type PropagationReport } from "./artefact"
import { Timing } from "./timing"

const scratch: ScratchDir[] = []

function dir(): string {
  const created = createScratchDirSync("enrollment-conformance-artefact")
  scratch.push(created)
  const target = join(created.path, "artefacts")
  mkdirSync(target)
  return target
}

afterEach(() => {
  for (const created of scratch.splice(0)) removeScratchDirSync(created)
})

function report(seconds: readonly number[]): PropagationReport {
  return Artefact.propagationReport({
    platform: "linux",
    schedule: "pull_request",
    generatedAt: new Date("2026-10-22T10:00:00.000Z"),
    runs: seconds.map((value, index) => ({
      index,
      revokedAt: new Date(Date.UTC(2026, 9, 22, 9, index, 0)).toISOString(),
      refusedAt: new Date(Date.UTC(2026, 9, 22, 9, index, 0) + value * 1000).toISOString(),
      seconds: value,
      attempts: Math.ceil(value),
    })),
    failedPoll: null,
    feedPollIntervals: [29.1, 31.7, 26.4],
    journey: { userKeyRevocationSeconds: 21.5, machineRevocationSeconds: 33.25 },
  })
}

describe("Artefact.propagationReport", () => {
  it("summarises the runs and states the bound", () => {
    const built = report([10, 20, 30, 40, 50])
    expect(built.summary).toEqual(Timing.summarise([10, 20, 30, 40, 50]))
    expect(built.boundSeconds).toBe(60)
    expect(built.pollIntervalSeconds).toBe(30)
    expect(built.withinBound).toBe(true)
    expect(built.feedPolls).toEqual({ observed: 3, intervalSummary: Timing.summarise([29.1, 31.7, 26.4]) })
  })

  it("marks a run above 60 s as outside the bound", () => {
    expect(report([10, 61]).withinBound).toBe(false)
  })

  it("reports no interval summary when no feed poll was observed", () => {
    const built = Artefact.propagationReport({
      platform: "windows",
      schedule: "nightly",
      generatedAt: new Date("2026-10-22T10:00:00.000Z"),
      runs: [
        {
          index: 0,
          revokedAt: "2026-10-22T09:00:00.000Z",
          refusedAt: "2026-10-22T09:00:12.000Z",
          seconds: 12,
          attempts: 12,
        },
      ],
      failedPoll: {
        injectedFailures: 1,
        seconds: 47.5,
        modelWorstCaseSeconds: Timing.worstCaseWithFailedPolls(1),
        feedPolls: [
          { at: "2026-10-22T09:00:20.000Z", outcome: "failed" },
          { at: "2026-10-22T09:00:36.000Z", outcome: "ok" },
        ],
      },
      feedPollIntervals: [],
      journey: null,
    })
    expect(built.feedPolls).toEqual({ observed: 0, intervalSummary: null })
    expect(built.failedPoll?.modelWorstCaseSeconds).toBe(54)
  })

  it("refuses a run whose seconds disagree with its timestamps", () => {
    expect(() =>
      Artefact.propagationReport({
        platform: "linux",
        schedule: "pull_request",
        generatedAt: new Date(),
        runs: [
          {
            index: 0,
            revokedAt: "2026-10-22T09:00:00.000Z",
            refusedAt: "2026-10-22T09:00:10.000Z",
            seconds: 30,
            attempts: 1,
          },
        ],
        failedPoll: null,
        feedPollIntervals: [],
        journey: null,
      }),
    ).toThrow()
  })

  it("refuses an empty run list", () => {
    expect(() => report([])).toThrow()
  })
})

describe("Artefact.write", () => {
  it("writes pretty JSON under the given name and leaves no temporary file", () => {
    const target = dir()
    const path = Artefact.write(target, "propagation", report([12, 18]))
    expect(path).toBe(join(target, "propagation.json"))
    expect(readdirSync(target)).toEqual(["propagation.json"])
    const parsed = Artefact.PropagationReport.parse(JSON.parse(readFileSync(path, "utf8")))
    expect(parsed.summary.maxSeconds).toBe(18)
  })

  it("refuses names that could leave the artefact directory", () => {
    const target = dir()
    for (const name of ["../x", "a/b", "a\\b", "", ".hidden", "x".repeat(81)]) {
      expect(() => Artefact.write(target, name, { ok: true })).toThrow()
    }
  })

  it("refuses to write anything that looks like a bearer, enrolment token or private key", () => {
    const target = dir()
    const jwt = ["eyJhbGciOiJSUzI1NiJ9", "eyJzdWIiOiJ4In0", "c2lnbmF0dXJlLXZhbHVl"].join(".")
    expect(() => Artefact.write(target, "leak", { bearer: jwt })).toThrow()
    expect(() =>
      Artefact.write(target, "leak", { nested: [{ token: "egt_11111111-1111-4111-8111-111111111111.abc" }] }),
    ).toThrow()
    expect(() => Artefact.write(target, "leak", { pem: "-----BEGIN PRIVATE KEY-----" })).toThrow()
    expect(readdirSync(target)).toEqual([])
  })
})
