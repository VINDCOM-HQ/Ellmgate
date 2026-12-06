import type { z } from "zod"
import { zEngineEventName, zEventFrame } from "@ellmgate-ai/sdk/engine-zod"
import type { EngineFrame } from "./protocol"

type EngineEventName = z.infer<typeof zEngineEventName>

export const EngineEvent = {
  messageChanged: "message.changed",
  messageDeleted: "message.deleted",
  blockChanged: "message.block.changed",
  blockDeleted: "message.block.deleted",
  approvalRequested: "approval.requested",
  approvalResolved: "approval.resolved",
  questionRequested: "question.requested",
  questionAnswered: "question.answered",
  questionDismissed: "question.dismissed",
  turnFinished: "session.turn.finished",
  turnFailed: "session.turn.failed",
  contextCompacted: "session.context.compacted",
  dlpRedacted: "session.dlp.redacted",
  secretDetected: "session.secret.detected",
  mcpAuthorizationRequired: "mcp_server.authorization.required",
  provisioningChanged: "provisioning.changed",
  settingsChanged: "settings.changed",
  signInExpired: "sign_in.expired",
  usageStatusChanged: "usage.status.changed",
  instructionsSynced: "workspace.instructions.synced",
  resyncRequired: "stream.resync_required",
} as const satisfies Record<string, EngineEventName>

export function parseEventData(data: string): EngineFrame | undefined {
  try {
    const parsed = zEventFrame.safeParse(JSON.parse(data))
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}
