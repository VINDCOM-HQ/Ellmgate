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

const SHELL_PERMISSIONS: ReadonlySet<string> = new Set(["bash", "shell"])

export function offersSession(request: Pick<PermissionRequest, "allowForSession">): boolean {
  return request.allowForSession === true
}

export function approvalChoices(offerSession: boolean): readonly string[] {
  return offerSession ? [APPROVE_CHOICE, ALLOW_SESSION_CHOICE, REJECT_CHOICE] : [APPROVE_CHOICE, REJECT_CHOICE]
}

export function sessionScopeText(permission: string | undefined): string {
  const target = permission && SHELL_PERMISSIONS.has(permission) ? "command" : "request"
  return `${ALLOW_SESSION_CHOICE} covers only this exact ${target}.`
}

export function describeAsk(request: Pick<PermissionRequest, "permission" | "patterns">): string {
  const permission = request.permission ?? ""
  if (SHELL_PERMISSIONS.has(permission) && request.patterns.length > 0) {
    const shown = request.patterns.slice(0, SHOWN_TARGETS).join(", ")
    return `run ${shown}`
  }
  return permission || "run this action"
}

export function approvalMessage(ask: string, permission: string | undefined, offerSession: boolean): string {
  return offerSession ? `${ask} ${sessionScopeText(permission)}` : ask
}

export function mapChoiceToReply(choice: string | undefined): PermissionReply {
  if (choice === APPROVE_CHOICE) return "allow_once"
  if (choice === ALLOW_SESSION_CHOICE) return "allow_always"
  return "deny"
}

const SHOWN_TARGETS = 3

function normalisePath(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\.\//, "")
}

export function diffForApproval<T extends { path: string; status?: string }>(
  diffs: readonly T[],
  patterns: readonly string[],
): T | undefined {
  const wanted = new Set(patterns.map(normalisePath))
  return diffs.find((entry) => wanted.has(normalisePath(entry.path)) && entry.status !== "deleted")
}

export function describeTargets(patterns: readonly string[]): string {
  if (patterns.length === 0) return "make an edit"
  const shown = patterns.slice(0, SHOWN_TARGETS)
  const more = patterns.length - shown.length
  return more > 0 ? `edit ${shown.join(", ")} and ${more} more` : `edit ${shown.join(", ")}`
}
