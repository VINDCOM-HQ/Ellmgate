import { z } from "zod"
import {
  SSE_CONTENT_TYPE,
  SSE_KEEPALIVE_FRAME,
  SSE_KEEPALIVE_INTERVAL_MS,
  SSE_RETRY_MS,
  SSE_STREAM_ERROR_EVENT,
  encodeSseEvent,
  encodeSseRetry,
} from "@ellmgate-ai/util/sse"
import type { HiveMindJobApi } from "@vindcom/platform-core/enterprise-contracts/hivemind-console"
import type { CourierFailure, CourierJob } from "@vindcom/platform-core/enterprise-contracts/hivemind-courier"
import { ApiError, parseInput } from "#lib/server/api-utils.ts"
import { requireAuth } from "#lib/server/auth.ts"
import { loadHiveMindConsole, loadHiveMindConsoleServer } from "#lib/server/enterprise-loader.ts"

export const HIVEMIND_JOB_EVENTS = { succeeded: "job.succeeded", failed: "job.failed" } as const

export const HIVEMIND_JOB_NO_STORE = { "Cache-Control": "no-store" } as const

export const HIVEMIND_JOB_STREAM_HEADERS = {
  "Content-Type": SSE_CONTENT_TYPE,
  "Cache-Control": "no-store",
  Connection: "keep-alive",
  "X-Accel-Buffering": "no",
} as const

const JobParams = z.strictObject({ jobId: z.uuid() })

const TERMINAL_EVENT_ID = "1"

export async function hiveMindJobCaller(request: Request): Promise<HiveMindJobApi> {
  await requireAuth(request)
  await (await loadHiveMindConsoleServer()).requireOperator(request)
  return (await loadHiveMindConsole()).api.jobs
}

export function hiveMindJobId(params: Readonly<Record<string, string>>): string {
  return parseInput(JobParams, { jobId: params.jobId }).jobId
}

export function hiveMindJobFailure(failure: CourierFailure): ApiError {
  if (failure.reason === "refused" && failure.code === "job_not_found") {
    return new ApiError(404, "The job was not found", "job_not_found")
  }
  if (failure.reason === "not_configured") {
    return new ApiError(503, "HiveMind Courier is not configured", "courier_not_configured")
  }
  if (failure.reason === "unreachable" || failure.reason === "timeout") {
    return new ApiError(503, "HiveMind Courier is not reachable", "courier_unavailable")
  }
  return new ApiError(502, "HiveMind Courier did not answer as expected", "courier_failed")
}

export function wantsEventStream(request: Request): boolean {
  return (request.headers.get("accept") ?? "").toLowerCase().includes(SSE_CONTENT_TYPE)
}

function terminalFrame(job: CourierJob): string {
  const event = job.status === "failed" ? HIVEMIND_JOB_EVENTS.failed : HIVEMIND_JOB_EVENTS.succeeded
  return encodeSseEvent({ event, id: TERMINAL_EVENT_ID, data: JSON.stringify(job) })
}

function failureFrame(failure: CourierFailure): string {
  const error = hiveMindJobFailure(failure)
  return encodeSseEvent({
    event: SSE_STREAM_ERROR_EVENT,
    id: TERMINAL_EVENT_ID,
    data: JSON.stringify({ code: error.code, message: error.message }),
  })
}

export function hiveMindJobStream(
  jobs: HiveMindJobApi,
  jobId: string,
  signal: AbortSignal,
  keepaliveMs: number = SSE_KEEPALIVE_INTERVAL_MS,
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
      const keepalive = setInterval(() => write(SSE_KEEPALIVE_FRAME), keepaliveMs)
      try {
        const settled = await jobs.awaitSettled(jobId, stop)
        if (settled.ok && settled.data.status !== "running") write(terminalFrame(settled.data))
        else if (!settled.ok) write(failureFrame(settled))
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
