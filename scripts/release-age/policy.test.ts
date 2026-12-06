import { describe, expect, it } from "bun:test"
import type { Entry } from "./entries.ts"
import {
  compareVersions,
  exceptionProblem,
  type OsvAdvisoryRecord,
  verifyExceptions,
  yankedProblem,
} from "./exceptions.ts"
import {
  describe as describeVerdict,
  isFailure,
  judge,
  MINIMUM_AGE_DAYS,
  parseExceptions,
  type ReleaseAgeException,
} from "./policy.ts"

const NOW = new Date("2026-12-04T00:00:00Z")
const ENTRY: Entry = { kind: "npm", name: "cross-spawn", version: "7.1.2", file: "bun.lock" }
const EXCEPTION: ReleaseAgeException = {
  kind: "npm",
  name: "cross-spawn",
  version: "7.1.2",
  advisory: "GHSA-ghv9-86vm-4v8m",
  reason: "Critical command injection fixed in 7.1.0",
}
const ADVISORY: OsvAdvisoryRecord = {
  id: "GHSA-ghv9-86vm-4v8m",
  affected: [
    {
      package: { ecosystem: "npm", name: "cross-spawn" },
      ranges: [{ type: "SEMVER", events: [{ introduced: "7.0.0" }, { fixed: "7.1.0" }] }],
    },
  ],
}

function daysAgo(days: number): Date {
  return new Date(NOW.getTime() - days * 86_400_000)
}

describe("judge", () => {
  it(`accepts releases at least ${MINIMUM_AGE_DAYS} days old`, () => {
    expect(judge(ENTRY, daysAgo(MINIMUM_AGE_DAYS), NOW, []).status).toBe("old_enough")
  })

  it("rejects younger releases, unknown dates and undatable sources", () => {
    const young = judge(ENTRY, daysAgo(MINIMUM_AGE_DAYS - 1), NOW, [])
    expect(young.status).toBe("too_new")
    expect(isFailure(young)).toBe(true)
    expect(isFailure(judge(ENTRY, null, NOW, []))).toBe(true)
    expect(isFailure(judge({ ...ENTRY, kind: "unverified" }, null, NOW, []))).toBe(true)
  })

  it("allows a young release only when it is an exception for that exact version", () => {
    expect(judge(ENTRY, daysAgo(1), NOW, [EXCEPTION]).status).toBe("zero_day_exception")
    expect(judge({ ...ENTRY, version: "7.1.3" }, daysAgo(1), NOW, [EXCEPTION]).status).toBe("too_new")
  })
})

describe("exception file", () => {
  it("refuses entries without a well-formed advisory id or a reason", () => {
    const bad = [{ ...EXCEPTION, advisory: "urgent" }]
    expect(() => parseExceptions(JSON.stringify(bad))).toThrow()
    expect(() => parseExceptions(JSON.stringify([{ ...EXCEPTION, reason: "short" }]))).toThrow()
    expect(parseExceptions(JSON.stringify([EXCEPTION]))).toEqual([EXCEPTION])
  })
})

describe("exception verification against OSV", () => {
  it("accepts a version at or after a fixed release of an advisory that names the package", () => {
    expect(exceptionProblem(EXCEPTION, ADVISORY)).toBeNull()
  })

  it("refuses unknown advisories, other packages and versions before the fix", () => {
    expect(exceptionProblem(EXCEPTION, null)).toContain("not a published advisory")
    expect(exceptionProblem({ ...EXCEPTION, name: "left-pad" }, ADVISORY)).toContain("does not name")
    expect(exceptionProblem({ ...EXCEPTION, version: "7.0.6" }, ADVISORY)).toContain("not at or after")
    const listed: OsvAdvisoryRecord = {
      id: ADVISORY.id,
      affected: [{ package: { ecosystem: "npm", name: "cross-spawn" }, versions: ["7.1.2"] }],
    }
    expect(exceptionProblem(EXCEPTION, listed)).toContain("as affected")
  })

  it("accepts a dependency that the fixed release of the advised package requires", () => {
    const companion: ReleaseAgeException = {
      ...EXCEPTION,
      name: "path-key",
      version: "4.0.1",
      fixes: { name: "cross-spawn", version: "7.1.2" },
    }
    expect(exceptionProblem(companion, ADVISORY)).toBeNull()
    expect(exceptionProblem({ ...companion, fixes: { name: "cross-spawn", version: "7.0.6" } }, ADVISORY)).toContain(
      "not at or after",
    )
  })

  it("only needs the advisory to exist for kinds OSV does not track", () => {
    expect(exceptionProblem({ ...EXCEPTION, kind: "image" }, { id: "CVE-2026-12345" })).toBeNull()
  })

  it("compares numeric versions", () => {
    expect(compareVersions("7.1.2", "7.1.0")).toBeGreaterThan(0)
    expect(compareVersions("7.0.6", "7.1.0")).toBeLessThan(0)
    expect(compareVersions("v1.2.3", "1.2.3")).toBe(0)
    expect(compareVersions("main", "1.0.0")).toBeNull()
  })
})

describe("verdict messages", () => {
  it("names the entry, its date and what to do for every status", () => {
    expect(describeVerdict(judge(ENTRY, daysAgo(30), NOW, []))).toContain("ok        npm cross-spawn@7.1.2 (bun.lock)")
    const young = describeVerdict(judge(ENTRY, daysAgo(3), NOW, []))
    expect(young).toContain("TOO NEW")
    expect(young).toContain("3 days old")
    expect(describeVerdict(judge(ENTRY, daysAgo(1), NOW, [EXCEPTION]))).toContain(
      "allowed early for GHSA-ghv9-86vm-4v8m",
    )
    expect(describeVerdict(judge(ENTRY, null, NOW, []))).toContain("no release date")
    expect(describeVerdict(judge({ ...ENTRY, kind: "unverified" }, null, NOW, []))).toContain("cannot date")
  })
})

describe("verifyExceptions", () => {
  it("looks each advisory up in OSV and reports the ones that do not hold", async () => {
    const seen: string[] = []
    const problems = await verifyExceptions([EXCEPTION, { ...EXCEPTION, advisory: "GHSA-2222-2222-2222" }], {
      fetcher: async (url) => {
        seen.push(url)
        return url.endsWith("GHSA-ghv9-86vm-4v8m") ? Response.json(ADVISORY) : new Response("", { status: 404 })
      },
      pause: async () => {},
      now: NOW,
    })
    expect(seen).toEqual([
      "https://api.osv.dev/v1/vulns/GHSA-ghv9-86vm-4v8m",
      "https://api.osv.dev/v1/vulns/GHSA-2222-2222-2222",
    ])
    expect(problems).toEqual(["GHSA-2222-2222-2222 is not a published advisory in OSV"])
  })
})

describe("upstream-yanked exceptions", () => {
  const yanked: ReleaseAgeException = {
    kind: "crate",
    name: "pin-project-lite",
    version: "0.2.19",
    advisory: "UPSTREAM-YANKED",
    reason: "Soundness fix; upstream yanked every earlier 0.2 release",
  }
  const releases = [
    { num: "0.2.19", yanked: false },
    { num: "0.2.18", yanked: true },
    { num: "0.2.17", yanked: true },
    { num: "0.1.1", yanked: false },
  ]

  it("accepts a crate whose previous release in the same line is yanked", () => {
    expect(yankedProblem(yanked, releases)).toBeNull()
  })

  it("refuses it when the previous release is live, the release itself is yanked, or it is not a crate", () => {
    const previousLive = [releases[0], { num: "0.2.18", yanked: false }, releases[2], releases[3]].flatMap((item) =>
      item ? [item] : [],
    )
    expect(yankedProblem(yanked, previousLive)).toContain("the release before it, 0.2.18, is not yanked")
    expect(yankedProblem(yanked, [...releases, { num: "0.2.5", yanked: false }])).toBeNull()
    expect(yankedProblem(yanked, [{ num: "0.2.19", yanked: true }])).toContain("not a live release")
    expect(yankedProblem({ ...yanked, version: "0.1.1" }, releases)).toContain("no earlier release")
    expect(yankedProblem({ ...yanked, kind: "npm" }, releases)).toContain("only to crates")
    expect(yankedProblem(yanked, null)).toContain("no release list")
  })

  it("reads the release list from crates.io", async () => {
    const problems = await verifyExceptions([yanked], {
      fetcher: async (url) =>
        url === "https://crates.io/api/v1/crates/pin-project-lite/versions?per_page=100"
          ? Response.json({ versions: releases })
          : new Response("", { status: 404 }),
      pause: async () => {},
      now: NOW,
    })
    expect(problems).toEqual([])
    expect(
      describeVerdict(
        judge({ ...ENTRY, kind: "crate", name: "pin-project-lite", version: "0.2.19" }, daysAgo(1), NOW, [yanked]),
      ),
    ).toContain("upstream yanked the release before it")
  })
})
