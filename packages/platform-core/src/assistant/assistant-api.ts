import z from "zod"
import { HouseTimestamp } from "../schemas/house-timestamp"
import { AssistantContext } from "../schemas/assistant-context"
import { ContextPolicy } from "../schemas/context-policy"

export namespace AssistantApi {
  export const BASE_PATH = "/api/v1/assistant"
  export const MAX_TITLE_LENGTH = 500
  export const MAX_TURN_TEXT_LENGTH = 100_000
  export const MESSAGES_PAGE = { defaultLimit: 100, maxLimit: 200 } as const

  export const Id = z.string().uuid()
  export const ProviderId = z.string().min(1).max(128)
  export const ModelId = z.string().min(1).max(255)
  const Count = z.number().int().nonnegative()
  const Instant = HouseTimestamp.Schema

  export const ModelRef = z.strictObject({ providerId: ProviderId, modelId: ModelId })
  export type ModelRef = z.infer<typeof ModelRef>

  export const ModelOption = z.strictObject({
    providerId: ProviderId,
    modelId: ModelId,
    label: z.string(),
    contextLimit: Count,
    outputLimit: Count,
  })
  export type ModelOption = z.infer<typeof ModelOption>

  export const BlockReason = z.enum([
    "license_required",
    "not_configured",
    "misconfigured",
    "no_permission",
    "no_model",
  ])
  export type BlockReason = z.infer<typeof BlockReason>

  export const ReadyStatus = z.strictObject({
    ready: z.literal(true),
    licensed: z.literal(true),
    personaName: z.string(),
    providerId: ProviderId,
    modelId: ModelId,
    modelStrategy: z.enum(["fixed", "routed"]),
    models: z.array(ModelOption),
    compaction: z.strictObject({ autoEnabled: z.boolean(), threshold: z.number().min(0).max(1) }),
  })
  export type ReadyStatus = z.infer<typeof ReadyStatus>

  export const BlockedStatus = z.strictObject({
    ready: z.literal(false),
    licensed: z.boolean(),
    reason: BlockReason,
    personaName: z.string().nullable(),
  })
  export type BlockedStatus = z.infer<typeof BlockedStatus>

  export const Status = z.discriminatedUnion("ready", [ReadyStatus, BlockedStatus])
  export type Status = z.infer<typeof Status>

  export const Session = z.strictObject({
    id: Id,
    title: z.string(),
    providerId: ProviderId.nullable(),
    modelId: ModelId.nullable(),
    createdAt: Instant,
    updatedAt: Instant,
  })
  export type Session = z.infer<typeof Session>

  export const CreateSessionBody = z.strictObject({
    title: z.string().min(1).max(MAX_TITLE_LENGTH).optional(),
    model: ModelRef.optional(),
  })
  export type CreateSessionBody = z.infer<typeof CreateSessionBody>

  export const Usage = z.strictObject({
    inputTokens: Count,
    outputTokens: Count,
    reasoningTokens: Count,
    cacheReadTokens: Count,
    cacheWriteTokens: Count,
  })
  export type Usage = z.infer<typeof Usage>

  export const FINISH_REASONS = ["stop", "length", "tool_calls", "content_filter", "cancelled", "error"] as const
  export const FinishReason = z.enum(FINISH_REASONS)
  export type FinishReason = z.infer<typeof FinishReason>

  export const FAILURE_CODES = [
    "assistant_request_failed",
    "context_length_exceeded",
    "context_length_exceeded_auto_compaction_off",
  ] as const
  export const FailureCode = z.enum(FAILURE_CODES)
  export type FailureCode = z.infer<typeof FailureCode>

  export function failureText(code: FailureCode): string {
    switch (code) {
      case "assistant_request_failed":
        return "Assistant request failed"
      case "context_length_exceeded":
        return ContextPolicy.overflowMessage(false)
      case "context_length_exceeded_auto_compaction_off":
        return ContextPolicy.overflowMessage(true)
    }
  }

  export const Message = z.strictObject({
    id: Id,
    sessionId: Id,
    role: z.enum(["user", "assistant"]),
    kind: z.enum(["chat", "compaction"]),
    text: z.string(),
    errorCode: FailureCode.nullable(),
    providerId: z.string().nullable(),
    modelId: z.string().nullable(),
    usage: Usage.nullable(),
    finishReason: FinishReason.nullable(),
    createdAt: Instant,
  })
  export type Message = z.infer<typeof Message>

  export const CreateTurnBody = z.strictObject({
    text: z
      .string()
      .max(MAX_TURN_TEXT_LENGTH)
      .refine((value) => value.trim().length > 0, "Message cannot be empty"),
    model: ModelRef.optional(),
    context: AssistantContext.Payload.strict(),
  })
  export type CreateTurnBody = z.infer<typeof CreateTurnBody>

  export const AcceptedTurn = z.strictObject({ sessionId: Id, turnId: Id, userMessageId: Id })
  export type AcceptedTurn = z.infer<typeof AcceptedTurn>

  export const CreateCompactionBody = z.strictObject({})

  export const AcceptedCompaction = z.strictObject({ sessionId: Id, turnId: Id })
  export type AcceptedCompaction = z.infer<typeof AcceptedCompaction>

  export const Cancellation = z.strictObject({ sessionId: Id, turnId: Id })
  export type Cancellation = z.infer<typeof Cancellation>

  export const EventsQuery = z.strictObject({ sessionId: Id.optional() })

  export const TurnKind = z.enum(["message", "compaction"])
  export type TurnKind = z.infer<typeof TurnKind>

  export const TurnStarted = z.strictObject({
    type: z.literal("session.turn.started"),
    sessionId: Id,
    turnId: Id,
    kind: TurnKind,
  })

  export const MessageCreated = z.strictObject({
    type: z.literal("message.created"),
    sessionId: Id,
    turnId: Id,
    message: Message,
  })

  export const MessageTextAppended = z.strictObject({
    type: z.literal("message.text.appended"),
    sessionId: Id,
    messageId: Id,
    delta: z.string().min(1),
  })

  export const MessageCompleted = z.strictObject({
    type: z.literal("message.completed"),
    sessionId: Id,
    messageId: Id,
    usage: Usage,
    finishReason: FinishReason,
  })

  export const ToolStarted = z.strictObject({
    type: z.literal("session.tool.started"),
    sessionId: Id,
    turnId: Id,
    toolName: z.string().min(1).max(128),
  })

  export const ContextCompacted = z.strictObject({
    type: z.literal("session.context.compacted"),
    sessionId: Id,
    turnId: Id,
    auto: z.boolean(),
    summaryMessageId: Id,
    promptTokensAfter: Count,
  })

  export const TurnFinished = z.strictObject({
    type: z.literal("session.turn.finished"),
    sessionId: Id,
    turnId: Id,
  })

  export const TurnFailed = z.strictObject({
    type: z.literal("session.turn.failed"),
    sessionId: Id,
    turnId: Id,
    messageId: Id.nullable(),
    code: FailureCode,
    message: z.string().min(1),
  })

  export const TurnCancelled = z.strictObject({
    type: z.literal("session.turn.cancelled"),
    sessionId: Id,
    turnId: Id,
  })

  export const Event = z.discriminatedUnion("type", [
    TurnStarted,
    MessageCreated,
    MessageTextAppended,
    MessageCompleted,
    ToolStarted,
    ContextCompacted,
    TurnFinished,
    TurnFailed,
    TurnCancelled,
  ])
  export type Event = z.infer<typeof Event>
  export type EventType = Event["type"]

  export const EVENT_TYPES: readonly EventType[] = [
    "session.turn.started",
    "message.created",
    "message.text.appended",
    "message.completed",
    "session.tool.started",
    "session.context.compacted",
    "session.turn.finished",
    "session.turn.failed",
    "session.turn.cancelled",
  ]

  export const TERMINAL_EVENT_TYPES: readonly EventType[] = [
    "session.turn.finished",
    "session.turn.failed",
    "session.turn.cancelled",
  ]

  export function promptTokensOf(usage: Usage): number {
    return usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens
  }

  export function sessionPath(sessionId: string): string {
    return `${BASE_PATH}/sessions/${sessionId}`
  }
}
