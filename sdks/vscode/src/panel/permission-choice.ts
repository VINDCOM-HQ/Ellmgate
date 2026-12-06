import type { z } from "zod"
import { zApprovalRequestedEvent } from "@ellmgate-ai/sdk/engine-zod"
import type { PermissionReply } from "./protocol"

export const APPROVE_CHOICE = "Approve"
export const ALLOW_SESSION_CHOICE = "Allow for This Session"
export const REJECT_CHOICE = "Reject"

export type PermissionRequest = z.infer<typeof zApprovalRequestedEvent>["approval"]

export function toPermissionRequest(data: Record<string, unknown>): PermissionRequest | undefined {
  const parsed = zApprovalRequestedEvent.safeParse(data)
  return parsed.success ? parsed.data.approval : undefined
}

export function mapChoiceToReply(choice: string | undefined): PermissionReply {
  if (choice === APPROVE_CHOICE) return "allow_once"
  if (choice === ALLOW_SESSION_CHOICE) return "allow_always"
  return "deny"
}
