import { mkdirSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { Timing } from "./timing"

const SECRET_PATTERNS: readonly RegExp[] = [
  /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
  /egt_[0-9a-f-]{36}\./,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
]
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/
const TIMESTAMP_TOLERANCE_SECONDS = 0.5

const Iso = z.string().datetime()
const Seconds = z.number().finite().nonnegative()

const SummarySchema = z.strictObject({
  count: z.number().int().positive(),
  minSeconds: Seconds,
  p50Seconds: Seconds,
  p95Seconds: Seconds,
  maxSeconds: Seconds,
  meanSeconds: Seconds,
})

const Run = z
  .strictObject({
    index: z.number().int().nonnegative(),
    revokedAt: Iso,
    refusedAt: Iso,
    seconds: Seconds,
    attempts: z.number().int().positive(),
  })
  .refine(
    (run) =>
      Math.abs((Date.parse(run.refusedAt) - Date.parse(run.revokedAt)) / 1000 - run.seconds) <=
      TIMESTAMP_TOLERANCE_SECONDS,
    { message: "seconds must match the revocation and refusal timestamps" },
  )

const FeedPoll = z.strictObject({ at: Iso, outcome: z.enum(["ok", "failed"]) })

const FailedPoll = z.strictObject({
  injectedFailures: z.number().int().positive(),
  seconds: Seconds.nullable(),
  modelWorstCaseSeconds: Seconds,
  feedPolls: z.array(FeedPoll),
})

const Journey = z.strictObject({
  userKeyRevocationSeconds: Seconds,
  machineRevocationSeconds: Seconds,
})

export namespace Artefact {
  export const PropagationReport = z.strictObject({
    v: z.literal(1),
    generatedAt: Iso,
    platform: z.enum(["linux", "windows", "darwin"]),
    schedule: z.string().min(1).max(32),
    pollIntervalSeconds: z.literal(Timing.POLL_INTERVAL_SECONDS),
    boundSeconds: z.literal(Timing.MAX_PROPAGATION_SECONDS),
    runs: z.array(Run).min(1),
    summary: SummarySchema,
    withinBound: z.boolean(),
    failedPoll: FailedPoll.nullable(),
    feedPolls: z.strictObject({ observed: z.number().int().nonnegative(), intervalSummary: SummarySchema.nullable() }),
    journey: Journey.nullable(),
  })

  export type Input = {
    readonly platform: "linux" | "windows" | "darwin"
    readonly schedule: string
    readonly generatedAt: Date
    readonly runs: readonly z.input<typeof Run>[]
    readonly failedPoll: z.input<typeof FailedPoll> | null
    readonly feedPollIntervals: readonly number[]
    readonly journey: z.input<typeof Journey> | null
  }

  export function propagationReport(input: Input): PropagationReport {
    if (input.runs.length === 0) throw new Error("a propagation report needs at least one run")
    const summary = Timing.summarise(input.runs.map((run) => run.seconds))
    return PropagationReport.parse({
      v: 1,
      generatedAt: input.generatedAt.toISOString(),
      platform: input.platform,
      schedule: input.schedule,
      pollIntervalSeconds: Timing.POLL_INTERVAL_SECONDS,
      boundSeconds: Timing.MAX_PROPAGATION_SECONDS,
      runs: input.runs,
      summary,
      withinBound: Timing.withinBound(summary),
      failedPoll: input.failedPoll,
      feedPolls: {
        observed: input.feedPollIntervals.length,
        intervalSummary: input.feedPollIntervals.length > 0 ? Timing.summarise(input.feedPollIntervals) : null,
      },
      journey: input.journey,
    })
  }

  export function write(directory: string, name: string, value: unknown): string {
    if (!SAFE_NAME.test(name)) throw new Error("artefact names are letters, digits, '-' and '_' only")
    const text = `${JSON.stringify(value, null, 2)}\n`
    if (SECRET_PATTERNS.some((pattern) => pattern.test(text))) {
      throw new Error(`artefact ${name} contains a value that looks like a credential; refusing to write it`)
    }
    mkdirSync(directory, { recursive: true })
    const path = join(directory, `${name}.json`)
    const temporary = join(directory, `.${name}.${process.pid}.tmp`)
    writeFileSync(temporary, text, { encoding: "utf8", mode: 0o644 })
    renameSync(temporary, path)
    return path
  }
}

export type PropagationReport = z.infer<typeof Artefact.PropagationReport>
