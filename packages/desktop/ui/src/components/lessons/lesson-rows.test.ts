import { describe, expect, test } from "bun:test"
import type { HarnessLesson } from "@ellmgate-ai/sdk"
import { expiryDate, lessonRows, lessonState, withoutLesson } from "./lesson-rows"

const lesson = (id: string, overrides: Partial<HarnessLesson> = {}): HarnessLesson => ({
  id,
  workspacePath: "/w",
  persona: "build",
  kind: "run_targeted_tests_before_full",
  note: "Run the targeted tests before the full suite.",
  status: "kept",
  evidence: { loopId: "lp_1", sessionId: "sn_1", candidate: 1 },
  provenance: { persona: "build", harnessVersion: 1, providerId: "p", modelId: "m", recordedAt: "2026-12-18T01:00:00.000Z" },
  createdAt: "2026-12-18T01:00:00.000Z",
  expiresAt: "2027-01-17T01:00:00.000Z",
  wins: 2,
  losses: 1,
  retired: false,
  ...overrides,
})

describe("lessonState", () => {
  test("reads a retired lesson as retired whatever its status", () => {
    expect(lessonState({ status: "kept", retired: true })).toBe("retired")
    expect(lessonState({ status: "pending", retired: false })).toBe("pending")
  })
})

describe("lessonRows", () => {
  test("puts lessons waiting for the person first, then kept, then retired", () => {
    const rows = lessonRows([
      lesson("ls_retired", { retired: true }),
      lesson("ls_kept"),
      lesson("ls_pending", { status: "pending" }),
    ])
    expect(rows.map((row) => row.id)).toEqual(["ls_pending", "ls_kept", "ls_retired"])
  })

  test("orders lessons in the same state by expiry", () => {
    const rows = lessonRows([
      lesson("ls_late", { expiresAt: "2027-02-01T00:00:00.000Z" }),
      lesson("ls_soon", { expiresAt: "2027-01-01T00:00:00.000Z" }),
    ])
    expect(rows.map((row) => row.id)).toEqual(["ls_soon", "ls_late"])
  })

  test("cleans the note, persona and subject the engine sent", () => {
    const [row] = lessonRows([lesson("ls_1", { note: "Run‮ tests\u0007", persona: "bu‎ild", subject: "src/‮app" })])
    expect(row).toMatchObject({ note: "Run tests", persona: "build", subject: "src/app" })
  })

  test("leaves the subject out when the lesson has none", () => {
    expect(lessonRows([lesson("ls_1")])[0]?.subject).toBeUndefined()
  })
})

describe("withoutLesson", () => {
  test("drops one lesson and keeps the rest", () => {
    const rows = lessonRows([lesson("ls_1"), lesson("ls_2")])
    expect(withoutLesson(rows, "ls_1").map((row) => row.id)).toEqual(["ls_2"])
    expect(rows).toHaveLength(2)
  })
})

describe("expiryDate", () => {
  test("writes the date for the person's locale", () => {
    expect(expiryDate(Date.UTC(2027, 0, 17, 12), "en-GB")).toBe("17 Jan 2027")
  })

  test("writes nothing for a date the engine could not give", () => {
    expect(expiryDate(Number.NaN, "en")).toBe("")
  })
})
