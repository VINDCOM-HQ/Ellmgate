import { and, eq } from "drizzle-orm"
import { z } from "zod"
import {
  SSE_CONTENT_TYPE,
  SSE_KEEPALIVE_FRAME,
  SSE_KEEPALIVE_INTERVAL_MS,
  SSE_RETRY_MS,
  encodeSseEvent,
  encodeSseRetry,
} from "@ellmgate-ai/util/sse"
import { runInTenantRlsScope } from "#db"
import { tenantDataKeyRotationTable } from "#schema"
import { ApiError, parseInput } from "#lib/server/api-utils.ts"
import { tenantKeyRingReady } from "#lib/server/tenant-dek.ts"
import { rotationJob, rotationView, type RotationJob } from "./progress"

export const ROTATION_JOB_EVENTS = { succeeded: "job.succeeded", failed: "job.failed" } as const
export const ROTATION_JOB_POLL_MS = 2_000
export const ROTATION_JOB_STREAM_MAX_MS = 10 * 60 * 1000
export const ROTATION_JOB_STREAM_HEADERS = {
  "Content-Type": SSE_CONTENT_TYPE,
  "Cache-Control": "no-store",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
} as const

const JobParams = z.strictObject({ rotationId: z.uuid() })
const TERMINAL_EVENT_ID = "1"

export function rotationJobId(params: Readonly<Record<string, string>>): string {
  return parseInput(JobParams, { rotationId: params.rotationId }).rotationId
}

function notFound(): ApiError {
  return new ApiError(404, "The job was not found", "job_not_found")
}

export async function loadRotationJob(tenantId: string, rotationId: string): Promise<RotationJob> {
  if (!(await tenantKeyRingReady())) throw notFound()
  const row = await runInTenantRlsScope(tenantId, async (tx) => {
    const [found] = await tx
      .select()
      .from(tenantDataKeyRotationTable)
      .where(and(eq(tenantDataKeyRotationTable.id, rotationId), eq(tenantDataKeyRotationTable.tenantId, tenantId)))
      .limit(1)
    return found
  })
  if (!row) throw notFound()
  return rotationJob(rotationView(row))
}

export function wantsEventStream(request: Request): boolean {
  return (request.headers.get("accept") ?? "").toLowerCase().includes(SSE_CONTENT_TYPE)
}

function terminalFrame(job: RotationJob): string {
  const event = job.status === "failed" ? ROTATION_JOB_EVENTS.failed : ROTATION_JOB_EVENTS.succeeded
  return encodeSseEvent({ event, id: TERMINAL_EVENT_ID, data: JSON.stringify(job) })
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener("abort", done, { once: true })
  })
}

async function settled(
  load: () => Promise<RotationJob>,
  signal: AbortSignal,
  pollMs: number,
  deadline: number,
): Promise<RotationJob | null> {
  for (let job = await load(); !signal.aborted; job = await load()) {
    if (job.status !== "running") return job
    if (Date.now() + pollMs > deadline) return null
    await pause(pollMs, signal)
  }
  return null
}

export function rotationJobStream(
  load: () => Promise<RotationJob>,
  signal: AbortSignal,
  options: { readonly pollMs?: number; readonly keepaliveMs?: number; readonly maxMs?: number } = {},
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  const closed = new AbortController()
  const stop = AbortSignal.any([signal, closed.signal])
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const write = (text: string) => {
        if (stop.aborted) return
        try {
          controller.enqueue(encoder.encode(text))
        } catch {
          closed.abort()
        }
      }
      write(encodeSseRetry(SSE_RETRY_MS))
      const keepalive = setInterval(() => write(SSE_KEEPALIVE_FRAME), options.keepaliveMs ?? SSE_KEEPALIVE_INTERVAL_MS)
      try {
        const deadline = Date.now() + (options.maxMs ?? ROTATION_JOB_STREAM_MAX_MS)
        const job = await settled(load, stop, options.pollMs ?? ROTATION_JOB_POLL_MS, deadline)
        if (job) write(terminalFrame(job))
      } finally {
        clearInterval(keepalive)
        if (!closed.signal.aborted) controller.close()
      }
    },
    cancel() {
      closed.abort()
    },
  })
}
