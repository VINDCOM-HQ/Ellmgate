import { z } from "zod"

export type JobOutcome = "success" | "failure" | "skipped"

export type JobResult = { readonly job: string; readonly outcome: JobOutcome }

const LogLine = z
  .object({
    msg: z.string().optional(),
    job: z.string().optional(),
    jobID: z.string().optional(),
    jobResult: z.string().optional(),
  })
  .passthrough()

const UNSUPPORTED = /Skipping unsupported platform/

function outcomeOf(result: string): JobOutcome {
  if (result === "success") return "success"
  if (result === "skipped") return "skipped"
  return "failure"
}

function parseLine(line: string): z.infer<typeof LogLine> | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith("{")) return null
  try {
    const parsed = LogLine.safeParse(JSON.parse(trimmed))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function jobResults(lines: readonly string[]): JobResult[] {
  const results = new Map<string, JobOutcome>()
  for (const line of lines) {
    const entry = parseLine(line)
    if (!entry) continue
    const job = (entry.job ?? entry.jobID)?.trim()
    if (!job) continue
    if (entry.jobResult) results.set(job, outcomeOf(entry.jobResult))
    else if (entry.msg && UNSUPPORTED.test(entry.msg) && !results.has(job)) results.set(job, "skipped")
  }
  return [...results].map(([job, outcome]) => ({ job, outcome }))
}

export function failed(results: readonly JobResult[]): boolean {
  return results.some((result) => result.outcome === "failure")
}

export function progressLine(line: string): string | null {
  const entry = parseLine(line)
  if (!entry?.msg) return null
  const job = (entry.job ?? entry.jobID ?? "").trim()
  if (entry.jobResult) return `${job}: ${entry.jobResult}`
  if (/^\s*(⭐|🚧|❌)/u.test(entry.msg)) return `${job}: ${entry.msg.trim()}`
  return null
}
