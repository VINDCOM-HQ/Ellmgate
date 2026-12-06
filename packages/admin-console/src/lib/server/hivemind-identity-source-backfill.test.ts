import { describe, expect, it } from "bun:test"
import type { HiveMindIdentitySourceBackfillSummary } from "@vindcom/platform-core/enterprise-contracts/hivemind-console"
import {
  IDENTITY_SOURCE_BACKFILL_RETRY_DELAYS_MS,
  backfillHiveMindIdentitySources,
  type IdentitySourceBackfillRuntime,
} from "./hivemind-identity-source-backfill.ts"

const TENANT = "7a7a0000-0000-4000-8000-00000000007a"
const OTHER_TENANT = "7b7b0000-0000-4000-8000-00000000007b"
const SUMMARY: HiveMindIdentitySourceBackfillSummary = { examined: 3, backfilled: 2, unresolved: 1 }

type Recorder = {
  readonly calls: string[]
  readonly audits: { tenantId: string; summary: HiveMindIdentitySourceBackfillSummary }[]
  readonly scheduled: { delayMs: number; run: () => void }[]
}

function runtime(
  outcomes: readonly (HiveMindIdentitySourceBackfillSummary | Error)[],
  overrides: Partial<IdentitySourceBackfillRuntime> = {},
): { runtime: IdentitySourceBackfillRuntime; recorder: Recorder } {
  const recorder: Recorder = { calls: [], audits: [], scheduled: [] }
  const queue = [...outcomes]
  const backfill = async (tenantId: string): Promise<HiveMindIdentitySourceBackfillSummary> => {
    recorder.calls.push(tenantId)
    const next = queue.shift() ?? SUMMARY
    if (next instanceof Error) throw next
    return next
  }
  return {
    recorder,
    runtime: {
      configured: () => true,
      tenantIds: async () => [TENANT],
      backfill: async () => backfill,
      audit: async (tenantId, summary) => {
        recorder.audits.push({ tenantId, summary })
      },
      schedule: (run, delayMs) => {
        recorder.scheduled.push({ delayMs, run })
      },
      ...overrides,
    },
  }
}

async function runScheduled(recorder: Recorder, index: number): Promise<void> {
  const task = recorder.scheduled[index]
  if (task === undefined) throw new Error(`no retry was scheduled at ${index}`)
  task.run()
  await Bun.sleep(0)
}

describe("HiveMind identity source backfill startup task", () => {
  it("does nothing when HiveMind is not configured", async () => {
    const { runtime: rt, recorder } = runtime([], { configured: () => false })
    await backfillHiveMindIdentitySources(rt)
    expect(recorder.calls).toEqual([])
  })

  it("does nothing when the Enterprise HiveMind module is absent", async () => {
    const { runtime: rt, recorder } = runtime([], { backfill: async () => null })
    await backfillHiveMindIdentitySources(rt)
    expect(recorder.calls).toEqual([])
    expect(recorder.audits).toEqual([])
  })

  it("backfills every tenant once and audits the counts only", async () => {
    const { runtime: rt, recorder } = runtime([SUMMARY, SUMMARY], {
      tenantIds: async () => [TENANT, OTHER_TENANT],
    })
    await backfillHiveMindIdentitySources(rt)
    expect(recorder.calls).toEqual([TENANT, OTHER_TENANT])
    expect(recorder.audits).toEqual([
      { tenantId: TENANT, summary: SUMMARY },
      { tenantId: OTHER_TENANT, summary: SUMMARY },
    ])
    expect(Object.keys(recorder.audits[0]?.summary ?? {}).sort()).toEqual(["backfilled", "examined", "unresolved"])
    expect(recorder.scheduled).toEqual([])
  })

  it("does not audit a run that changed nothing", async () => {
    const { runtime: rt, recorder } = runtime([{ examined: 1, backfilled: 0, unresolved: 1 }])
    await backfillHiveMindIdentitySources(rt)
    expect(recorder.calls).toEqual([TENANT])
    expect(recorder.audits).toEqual([])
  })

  it("retries a failed tenant after a delay and audits once it succeeds", async () => {
    const { runtime: rt, recorder } = runtime([new Error("relation does not exist"), SUMMARY])
    await backfillHiveMindIdentitySources(rt)
    expect(recorder.audits).toEqual([])
    expect(recorder.scheduled.map((task) => task.delayMs)).toEqual([IDENTITY_SOURCE_BACKFILL_RETRY_DELAYS_MS[0]])
    await runScheduled(recorder, 0)
    expect(recorder.calls).toEqual([TENANT, TENANT])
    expect(recorder.audits).toEqual([{ tenantId: TENANT, summary: SUMMARY }])
  })

  it("gives up after the last retry", async () => {
    const failures = IDENTITY_SOURCE_BACKFILL_RETRY_DELAYS_MS.map(() => new Error("unavailable"))
    const { runtime: rt, recorder } = runtime([new Error("unavailable"), ...failures])
    await backfillHiveMindIdentitySources(rt)
    for (const index of IDENTITY_SOURCE_BACKFILL_RETRY_DELAYS_MS.keys()) await runScheduled(recorder, index)
    expect(recorder.scheduled.map((task) => task.delayMs)).toEqual([...IDENTITY_SOURCE_BACKFILL_RETRY_DELAYS_MS])
    expect(recorder.calls).toHaveLength(IDENTITY_SOURCE_BACKFILL_RETRY_DELAYS_MS.length + 1)
    expect(recorder.audits).toEqual([])
  })

  it("keeps going with the other tenants when one fails", async () => {
    const { runtime: rt, recorder } = runtime([new Error("unavailable"), SUMMARY], {
      tenantIds: async () => [TENANT, OTHER_TENANT],
    })
    await backfillHiveMindIdentitySources(rt)
    expect(recorder.calls).toEqual([TENANT, OTHER_TENANT])
    expect(recorder.audits).toEqual([{ tenantId: OTHER_TENANT, summary: SUMMARY }])
    expect(recorder.scheduled).toHaveLength(1)
  })
})
