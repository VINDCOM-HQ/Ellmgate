import { ApiError } from "@vindcom/platform-core/http/api-error"
import type { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"

const FINISH_REASONS: Readonly<Record<string, AssistantApi.FinishReason>> = {
  stop: "stop",
  length: "length",
  "tool-calls": "tool_calls",
  tool_calls: "tool_calls",
  "content-filter": "content_filter",
  content_filter: "content_filter",
  cancelled: "cancelled",
  error: "error",
  other: "stop",
  unknown: "stop",
}

export function assistantFinishReason(raw: string): AssistantApi.FinishReason {
  const reason = Object.hasOwn(FINISH_REASONS, raw) ? FINISH_REASONS[raw] : undefined
  if (reason === undefined) {
    throw new ApiError(500, "The model answered with an unknown finish reason", "assistant_finish_reason_unknown")
  }
  return reason
}
