import { z } from "zod"

export const MCP_CAPTURE_EXPLANATION =
  "Every tool call to this server is recorded with who made it, the tool, the outcome and how long it took. Arguments and results are kept only after the installed data protection scanner (Enterprise) has redacted them, and are sealed with this deployment's data key. Without that scanner, or when its policy cannot be read, only the call details are kept. Each payload is cut at 64 KiB, and records are removed when the trace retention window ends."

export const MCP_CAPTURE_OFF_NOTE =
  "Payload capture is off for this server, so its tool calls are not recorded. Calls captured while it was on stay until the retention window ends."

export const CapturedCall = z.object({
  id: z.string(),
  occurredAt: z.string(),
  toolName: z.string(),
  wireName: z.string(),
  surface: z.string(),
  userId: z.string(),
  integrationKeyId: z.string().nullable(),
  requestId: z.string().nullable(),
  sessionId: z.string().nullable(),
  outcome: z.string(),
  isError: z.boolean(),
  durationMs: z.number(),
  payloadsWithheld: z.boolean(),
  arguments: z.string().nullable(),
  result: z.string().nullable(),
  argumentsTruncated: z.boolean(),
  resultTruncated: z.boolean(),
})
export type CapturedCall = z.infer<typeof CapturedCall>

export interface CapturedOutcomeDisplay {
  readonly label: string
  readonly badgeClass: string
}

const OUTCOMES: Readonly<Record<string, CapturedOutcomeDisplay>> = {
  completed: { label: "Completed", badgeClass: "badge-green" },
  timed_out: { label: "Timed out", badgeClass: "badge-amber" },
  failed: { label: "Failed", badgeClass: "badge-red" },
}

const TOOL_ERROR: CapturedOutcomeDisplay = { label: "Tool reported an error", badgeClass: "badge-amber" }
const UNKNOWN: CapturedOutcomeDisplay = { label: "Unknown", badgeClass: "badge-gray" }

export function describeCapturedOutcome(call: { outcome: string; isError: boolean }): CapturedOutcomeDisplay {
  if (call.outcome === "completed" && call.isError) return TOOL_ERROR
  return OUTCOMES[call.outcome] ?? UNKNOWN
}

export function describeCapturedPayload(input: {
  payloadsWithheld: boolean
  value: string | null
  truncated: boolean
}): string {
  if (input.payloadsWithheld) {
    return "Payload not stored: no data protection scanner could redact it, so only the call details were kept."
  }
  if (input.value === null || input.value.length === 0) return "None"
  return input.truncated ? `${input.value}\n\n(cut at 64 KiB)` : input.value
}

export function readCapturedCalls(body: unknown): CapturedCall[] {
  if (typeof body !== "object" || body === null) return []
  const data = (body as Record<string, unknown>).data
  if (!Array.isArray(data)) return []
  return data.flatMap((row) => {
    const parsed = CapturedCall.safeParse(row)
    return parsed.success ? [parsed.data] : []
  })
}
