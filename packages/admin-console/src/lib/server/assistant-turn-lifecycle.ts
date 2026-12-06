import { AssistantApi } from "@vindcom/platform-core/assistant/assistant-api"
import { emitAssistantEvent, type AssistantAudience } from "#lib/server/assistant-events.ts"
import type { AssistantTurn } from "#lib/server/assistant-turns.ts"
import { logger } from "#lib/server/server-logger.ts"

export type AssistantTurnFailureDetail = {
  readonly messageId: string | null
  readonly code: AssistantApi.FailureCode
  readonly message: string
}

export function assistantTurnFailureDetail(
  code: AssistantApi.FailureCode,
  messageId: string | null,
): AssistantTurnFailureDetail {
  return { messageId, code, message: AssistantApi.failureText(code) }
}

export const ASSISTANT_REQUEST_FAILED: AssistantTurnFailureDetail = assistantTurnFailureDetail(
  "assistant_request_failed",
  null,
)

export class AssistantTurnFailure extends Error {
  readonly detail: AssistantTurnFailureDetail

  constructor(detail: AssistantTurnFailureDetail, options?: ErrorOptions) {
    super(detail.message, options)
    this.detail = detail
    this.name = "AssistantTurnFailure"
  }
}

export type DriveAssistantTurnInput = {
  readonly audience: AssistantAudience
  readonly sessionId: string
  readonly turn: AssistantTurn
  readonly kind: AssistantApi.TurnKind
  readonly work: () => Promise<void>
}

function outcomeOf(input: DriveAssistantTurnInput, error: unknown): AssistantApi.Event {
  const ids = { sessionId: input.sessionId, turnId: input.turn.turnId }
  if (input.turn.signal.aborted) return { type: "session.turn.cancelled", ...ids }
  if (!(error instanceof AssistantTurnFailure)) {
    logger.error("assistant turn failed", { error, kind: input.kind })
  }
  const detail = error instanceof AssistantTurnFailure ? error.detail : ASSISTANT_REQUEST_FAILED
  return { type: "session.turn.failed", ...ids, ...detail }
}

async function settle(input: DriveAssistantTurnInput): Promise<AssistantApi.Event> {
  try {
    await input.work()
    return { type: "session.turn.finished", sessionId: input.sessionId, turnId: input.turn.turnId }
  } catch (error) {
    return outcomeOf(input, error)
  }
}

export async function driveAssistantTurn(input: DriveAssistantTurnInput): Promise<void> {
  emitAssistantEvent(input.audience, {
    type: "session.turn.started",
    sessionId: input.sessionId,
    turnId: input.turn.turnId,
    kind: input.kind,
  })
  const outcome = await settle(input)
  await input.turn.release()
  emitAssistantEvent(input.audience, outcome)
}

export function startInBackground(run: () => Promise<void>): void {
  void run().catch((error: unknown) => logger.error("assistant background turn crashed", { error }))
}
