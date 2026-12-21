import { describe, expect, test } from "bun:test"
import { NAME_LIMIT, NAME_MARK, attemptLabel, displayName, requestOrigins, splitAtName } from "./request-origin"

const base = { id: "ap_1", sessionId: "sn_child" }

describe("requestOrigins", () => {
  test("names the harness check script and the event that ran it", () => {
    const request = { ...base, harnessCheck: { script: "lint", event: "before_finish" as const } }
    expect(requestOrigins(request)).toEqual([{ kind: "check", name: "lint", event: "before_finish" }])
  })

  test("names the reviewer sub-agent a harness check started", () => {
    const request = { ...base, harnessCheckSubAgent: { persona: "code-review", event: "file_changed" as const } }
    expect(requestOrigins(request)).toEqual([{ kind: "reviewer", name: "code-review", event: "file_changed" }])
  })

  test("keeps the engine's attempt index", () => {
    expect(requestOrigins({ ...base, probe: { loopId: "lp_1", index: 1 } })).toEqual([{ kind: "probe", index: 1 }])
    expect(requestOrigins({ ...base, probe: { loopId: "lp_1", index: 0 } })).toEqual([{ kind: "probe", index: 0 }])
  })

  test("keeps every label the engine sent, check first", () => {
    const request = {
      ...base,
      probe: { loopId: "lp_1", index: 2 },
      harnessCheck: { script: "tests", event: "check_failed" as const },
    }
    expect(requestOrigins(request).map((origin) => origin.kind)).toEqual(["check", "probe"])
  })

  test("drops a label whose name is empty after cleaning", () => {
    const request = { ...base, harnessCheck: { script: "‮\u0007 ", event: "before_finish" as const } }
    expect(requestOrigins(request)).toEqual([])
  })

  test("shows nothing for a plain request", () => {
    expect(requestOrigins({})).toEqual([])
  })
})

describe("displayName", () => {
  test("strips control and direction characters and collapses spaces", () => {
    expect(displayName("li‮nt\u0000  \n check")).toBe("lint check")
  })

  test("caps a long name with an ellipsis", () => {
    const shown = displayName("x".repeat(200))
    expect(shown).toBe(`${"x".repeat(NAME_LIMIT)}…`)
  })

  test("keeps markup as plain text", () => {
    expect(displayName("<img src=x onerror=alert(1)>")).toBe("<img src=x onerror=alert(1)>")
  })
})

describe("attemptLabel", () => {
  test("names index 0 the base attempt", () => {
    expect(attemptLabel(0)).toEqual({ key: "chat.harness.probeBase" })
  })

  test("numbers every other attempt as the engine titles its session", () => {
    expect(attemptLabel(1)).toEqual({ key: "chat.harness.probe", vars: { attempt: 1 } })
    expect(attemptLabel(3)).toEqual({ key: "chat.harness.probe", vars: { attempt: 3 } })
  })
})

describe("splitAtName", () => {
  test("splits a translated sentence around the name mark", () => {
    expect(splitAtName(`Harness check ${NAME_MARK} before finishing`)).toEqual({
      before: "Harness check ",
      after: " before finishing",
    })
  })

  test("follows the locale's word order", () => {
    expect(splitAtName(`vor dem Abschluss, Prüfung ${NAME_MARK}`)).toEqual({
      before: "vor dem Abschluss, Prüfung ",
      after: "",
    })
  })

  test("puts the whole sentence first when the mark is missing", () => {
    expect(splitAtName("Harness check")).toEqual({ before: "Harness check", after: "" })
  })
})
