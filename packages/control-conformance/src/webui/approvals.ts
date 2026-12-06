import { z } from "zod"
import type { ApprovalOfferSeen, ToolOutcome } from "../runner/outcome"

export type ApprovalReply = "deny" | "once" | "always"

export type SseFrame = { readonly event: string; readonly data: string }

export type TurnFacts = {
  readonly approvals: number
  readonly approvalOffers: readonly ApprovalOfferSeen[]
  readonly approvalRefusals: readonly string[]
  readonly tools: readonly ToolOutcome[]
}

export const NO_TURN_FACTS: TurnFacts = { approvals: 0, approvalOffers: [], approvalRefusals: [], tools: [] }

export const DECISIONS: Readonly<Record<ApprovalReply, string>> = {
  deny: "deny",
  once: "allow_once",
  always: "allow_always",
}

const Requested = z.object({ id: z.string().min(1), sessionApproval: z.boolean() })
const ToolEnded = z.object({ toolName: z.string(), status: z.enum(["done", "error"]) })

export type DecisionSender = (approvalId: string, decision: string) => Promise<string | null>

export function frameReader(): { readonly push: (chunk: string) => SseFrame[]; readonly flush: () => SseFrame[] } {
  let buffer = ""
  let event = ""
  let data: string[] = []
  const lines = (text: string): SseFrame[] => {
    const frames: SseFrame[] = []
    for (const raw of text.split("\n").slice(0, -1)) {
      const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw
      if (line.length === 0) {
        if (event.length > 0 || data.length > 0) frames.push({ event, data: data.join("\n") })
        event = ""
        data = []
        continue
      }
      if (line.startsWith("event:")) event = line.slice(6).trim()
      if (line.startsWith("data:")) data = [...data, line.slice(5).trim()]
    }
    return frames
  }
  return {
    push(chunk) {
      buffer += chunk
      const end = buffer.lastIndexOf("\n")
      if (end < 0) return []
      const complete = buffer.slice(0, end + 1)
      buffer = buffer.slice(end + 1)
      return lines(complete)
    },
    flush() {
      const rest = buffer
      buffer = ""
      return lines(`${rest}\n\n`)
    },
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

export function approvalTracker(replies: readonly ApprovalReply[], send: DecisionSender) {
  let facts: TurnFacts = NO_TURN_FACTS
  return {
    async see(frame: SseFrame): Promise<void> {
      if (frame.event === "turn.tool.finished") {
        const ended = ToolEnded.safeParse(parseJson(frame.data))
        if (!ended.success) return
        const tool: ToolOutcome = {
          name: ended.data.toolName,
          succeeded: ended.data.status === "done",
          failure: ended.data.status === "done" ? null : "error",
        }
        facts = { ...facts, tools: [...facts.tools, tool] }
        return
      }
      if (frame.event !== "turn.approval.requested") return
      const requested = Requested.safeParse(parseJson(frame.data))
      if (!requested.success) return
      const reply = replies[facts.approvals]
      facts = {
        ...facts,
        approvals: facts.approvals + 1,
        approvalOffers: [...facts.approvalOffers, { sessionApproval: requested.data.sessionApproval, alwaysPatterns: [] }],
      }
      if (reply === undefined) return
      const refusal = await send(requested.data.id, DECISIONS[reply])
      if (refusal !== null) facts = { ...facts, approvalRefusals: [...facts.approvalRefusals, refusal] }
    },
    facts(): TurnFacts {
      return facts
    },
  }
}
