import { z } from "zod"
import type { TurnEvent } from "@vindcom/platform-core/gateway-api/schemas.gen"
import { decodeTurnFrame } from "@vindcom/platform-core/gateway-api/turn-events"
import type { GatewayChatDelta } from "@/api/gateway-client"
import {
  COMPACTED_NOTICE,
  CONTEXT_OVERFLOW_CODE,
  CONTEXT_OVERFLOW_MESSAGE,
  isContextOverflowCode,
} from "@/utils/context-governance"
import { QUOTA_EXCEEDED_CODE, isQuotaExceededCode, quotaExceededMessage, quotaLimitFrom } from "@/utils/quota-error"
import { ACCOUNT_SUSPENDED_CODE, ACCOUNT_SUSPENDED_MESSAGE, isAccountSuspendedCode } from "@/utils/account-suspended"
import { GATEWAY_FAILURE_MESSAGES, TURN_FAILED_MESSAGE, isResponseCode } from "@/utils/gateway-failure"
import { turnRefusalMessage } from "@/utils/gateway-refusal"

export const SUBAGENT_FAILED_MESSAGE = "The sub-agent task failed."

export const TURN_PROTOCOL_MESSAGE = "The gateway sent a reply this app cannot read. Reload the page and try again."

const UnlistedFailure = z.looseObject({ code: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/) })

type FailureFields = { readonly code: string }

function failureDelta(failure: FailureFields): GatewayChatDelta {
  if (isContextOverflowCode(failure.code)) {
    return { type: "error", message: CONTEXT_OVERFLOW_MESSAGE, code: CONTEXT_OVERFLOW_CODE }
  }
  if (isAccountSuspendedCode(failure.code)) {
    return { type: "error", message: ACCOUNT_SUSPENDED_MESSAGE, code: ACCOUNT_SUSPENDED_CODE }
  }
  if (isQuotaExceededCode(failure.code)) {
    return { type: "error", message: quotaExceededMessage(quotaLimitFrom(failure)), code: QUOTA_EXCEEDED_CODE }
  }
  if (failure.code && isResponseCode(failure.code)) {
    return { type: "error", message: GATEWAY_FAILURE_MESSAGES[failure.code], code: failure.code }
  }
  const refusal = turnRefusalMessage(failure.code)
  if (refusal) return { type: "error", message: refusal, code: failure.code }
  return { type: "error", message: TURN_FAILED_MESSAGE, ...(failure.code ? { code: failure.code } : {}) }
}

export function turnEventToDelta(turn: TurnEvent): GatewayChatDelta {
  switch (turn.event) {
    case "turn.text.appended":
      return { type: "delta", content: turn.data.content }
    case "turn.reasoning.appended":
      return { type: "reasoning", thinking: turn.data.thinking }
    case "turn.usage.reported":
      return { type: "usage", ...turn.data }
    case "turn.finished":
      return {
        type: "done",
        ...(turn.data.assistantMessageId ? { assistantMessageId: turn.data.assistantMessageId } : {}),
        finishReason: turn.data.finishReason,
        refusalClass: turn.data.refusalClass,
        policyHold: turn.data.policyHold,
      }
    case "turn.failed":
      return failureDelta(turn.data)
    case "session.context.compacted":
      return { type: "compaction", message: COMPACTED_NOTICE }
    case "turn.provider.retried":
      return { type: "provider_retry", stage: turn.data.stage }
    case "turn.rate_limit.reported":
      return { type: "rate_limit" }
    case "turn.tool_call.requested":
      return { type: "tool_call", id: turn.data.id, name: turn.data.name }
    case "subagent.started":
      return { type: "subagent_start", ...turn.data }
    case "subagent.text.appended":
      return { type: "subagent_delta", ...turn.data }
    case "subagent.finished":
      return { type: "subagent_done", ...turn.data }
    case "subagent.failed":
      return { type: "subagent_error", id: turn.data.id, message: SUBAGENT_FAILED_MESSAGE }
    case "turn.tool.started":
      return { type: "tool_start", ...turn.data }
    case "turn.tool.finished":
      return { type: "tool_end", ...turn.data }
    case "turn.budget.warned":
      return { type: "budget_warning", notice: turn.data }
    case "turn.approval.requested":
      return { type: "approval_requested", ...turn.data }
    case "turn.approval.resolved":
      return { type: "approval_resolved", id: turn.data.id, outcome: turn.data.outcome }
  }
}

function jsonOf(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return undefined
  }
}

function unlistedFailureDelta(frame: { event: string; data: string }): GatewayChatDelta | null {
  if (frame.event !== "turn.failed") return null
  const parsed = UnlistedFailure.safeParse(jsonOf(frame.data))
  return parsed.success ? failureDelta(parsed.data) : null
}

export function nativeGatewayFrameToDelta(frame: { event: string; data: string }): GatewayChatDelta {
  const decoded = decodeTurnFrame({ event: frame.event, data: frame.data })
  if (decoded.ok) return turnEventToDelta(decoded.event)
  if (decoded.reason === "skipped_notice") return { type: "notice_skipped" }
  return unlistedFailureDelta(frame) ?? { type: "error", message: TURN_PROTOCOL_MESSAGE }
}
