import { produce, reconcile, type SetStoreFunction, type Store } from "solid-js/store"
import type {
  AgentSession,
  ApprovalRequest,
  EventFrame,
  MessageBlock,
  QuestionPrompt,
  SessionMessage,
  Workspace,
} from "@ellmgate-ai/sdk"
import type { State } from "./types"
import { trimSessions } from "./session-trim"
import {
  insertSortedCopy,
  insertionIndex,
  locateById,
  removeSorted,
  upsertSorted,
  type SortedSlot,
} from "./sorted-slot"
import { byId, byOrder, newestFirst } from "./utils"

type GlobalEventInput = {
  frame: EventFrame
  project: Workspace[]
  setGlobalProject: (next: Workspace[] | ((draft: Workspace[]) => void)) => void
  refresh: () => void
  provisioningChanged?: () => void
}

type DirectoryEventInput = {
  frame: EventFrame
  store: Store<State>
  setStore: SetStoreFunction<State>
  push: (directory: string) => void
  directory: string
}

type SessionKeyed = "message" | "session_diff" | "todo" | "permission" | "question" | "session_status"

const SESSION_KEYED: readonly SessionKeyed[] = [
  "message",
  "session_diff",
  "todo",
  "permission",
  "question",
  "session_status",
]

export function applyGlobalEvent(input: GlobalEventInput) {
  const frame = input.frame
  if (frame.event === "provisioning.changed" || frame.event === "settings.changed") {
    if (frame.event === "provisioning.changed") input.provisioningChanged?.()
    input.refresh()
    return
  }
  if (frame.event !== "workspace.changed") return
  const incoming = frame.data.workspace
  const hit = locateById(input.project, incoming.id)
  input.setGlobalProject((draft) => {
    if (hit.found) draft[hit.index] = { ...draft[hit.index], ...incoming }
    else draft.splice(insertionIndex(draft, incoming, byId), 0, incoming)
  })
}

export function withoutBlocks(message: SessionMessage): SessionMessage {
  const { blocks: _blocks, ...rest } = message
  return rest
}

function messageSlot(ctx: DirectoryEventInput, sessionId: string): SortedSlot<SessionMessage> {
  return {
    read: () => ctx.store.message[sessionId],
    seed: (item) => ctx.setStore("message", sessionId, [item]),
    replace: (index, item) => ctx.setStore("message", sessionId, index, reconcile(item)),
    edit: (change) => ctx.setStore("message", sessionId, produce(change)),
    compare: byOrder,
  }
}

function blockSlot(ctx: DirectoryEventInput, messageId: string): SortedSlot<MessageBlock> {
  return {
    read: () => ctx.store.block[messageId],
    seed: (item) => ctx.setStore("block", messageId, [item]),
    replace: (index, item) => ctx.setStore("block", messageId, index, reconcile(item)),
    edit: (change) => ctx.setStore("block", messageId, produce(change)),
    compare: byOrder,
  }
}

function approvalSlot(ctx: DirectoryEventInput, sessionId: string): SortedSlot<ApprovalRequest> {
  return {
    read: () => ctx.store.permission[sessionId],
    seed: (item) => ctx.setStore("permission", sessionId, [item]),
    replace: (index, item) => ctx.setStore("permission", sessionId, index, reconcile(item)),
    edit: (change) => ctx.setStore("permission", sessionId, produce(change)),
    compare: byId,
  }
}

function questionSlot(ctx: DirectoryEventInput, sessionId: string): SortedSlot<QuestionPrompt> {
  return {
    read: () => ctx.store.question[sessionId],
    seed: (item) => ctx.setStore("question", sessionId, [item]),
    replace: (index, item) => ctx.setStore("question", sessionId, index, reconcile(item)),
    edit: (change) => ctx.setStore("question", sessionId, produce(change)),
    compare: byId,
  }
}

function purgeSessionCaches(ctx: DirectoryEventInput, sessionId: string) {
  if (!sessionId) return
  if (!SESSION_KEYED.some((key) => ctx.store[key][sessionId] !== undefined)) return
  ctx.setStore(
    produce((draft) => {
      const messageIds = (draft.message[sessionId] ?? []).map((message) => message?.id).filter(Boolean)
      messageIds.forEach((id) => delete draft.block[id])
      SESSION_KEYED.forEach((key) => delete draft[key][sessionId])
    }),
  )
}

function placeSession(ctx: DirectoryEventInput, session: AgentSession) {
  const hit = locateById(ctx.store.session, session.id)
  if (hit.found) {
    ctx.setStore("session", hit.index, reconcile(session))
    return false
  }
  const next = trimSessions(insertSortedCopy(ctx.store.session, session, newestFirst), {
    limit: ctx.store.limit,
    permission: ctx.store.permission,
  })
  ctx.setStore("session", reconcile(next, { key: "id" }))
  return true
}

function dropSession(ctx: DirectoryEventInput, session: AgentSession) {
  const hit = locateById(ctx.store.session, session.id)
  if (hit.found)
    ctx.setStore(
      "session",
      produce((draft) => void draft.splice(hit.index, 1)),
    )
  purgeSessionCaches(ctx, session.id)
  if (!session.parentId) ctx.setStore("sessionTotal", (total) => Math.max(0, total - 1))
}

function placeMessage(ctx: DirectoryEventInput, message: SessionMessage) {
  upsertSorted(messageSlot(ctx, message.sessionId), withoutBlocks(message))
  if (message.blocks) ctx.setStore("block", message.id, reconcile([...message.blocks].sort(byOrder), { key: "id" }))
}

function dropMessage(ctx: DirectoryEventInput, sessionId: string, messageId: string) {
  ctx.setStore(
    produce((draft) => {
      const list = draft.message[sessionId]
      const hit = list ? locateById(list, messageId) : undefined
      if (list && hit?.found) list.splice(hit.index, 1)
      delete draft.block[messageId]
    }),
  )
}

function dropBlock(ctx: DirectoryEventInput, messageId: string, blockId: string) {
  if (!removeSorted(blockSlot(ctx, messageId), blockId)) return
  if (ctx.store.block[messageId]?.length !== 0) return
  ctx.setStore(produce((draft) => void delete draft.block[messageId]))
}

function applySessionFrame(ctx: DirectoryEventInput, frame: EventFrame) {
  switch (frame.event) {
    case "session.opened": {
      const inserted = placeSession(ctx, frame.data.session)
      if (inserted && !frame.data.session.parentId) ctx.setStore("sessionTotal", (total) => total + 1)
      return
    }
    case "session.changed":
      if (frame.data.session.archivedAt) dropSession(ctx, frame.data.session)
      else placeSession(ctx, frame.data.session)
      return
    case "session.removed":
      dropSession(ctx, frame.data.session)
      return
    case "session.plan.changed":
      ctx.setStore("todo", frame.data.sessionId, reconcile(frame.data.items, { key: "id" }))
      return
    case "session.activity.changed":
      ctx.setStore("session_status", frame.data.activity.sessionId, reconcile(frame.data.activity))
      return
    case "session.policy_blocked": {
      const hit = locateById(ctx.store.session, frame.data.sessionId)
      if (hit.found) ctx.setStore("session", hit.index, "policyHold", { ...frame.data.hold })
      return
    }
  }
}

function applyMessageFrame(ctx: DirectoryEventInput, frame: EventFrame) {
  switch (frame.event) {
    case "message.changed":
      placeMessage(ctx, frame.data.message)
      return
    case "message.deleted":
      dropMessage(ctx, frame.data.sessionId, frame.data.messageId)
      return
    case "message.block.changed":
      upsertSorted(blockSlot(ctx, frame.data.block.messageId), frame.data.block)
      return
    case "message.block.deleted":
      dropBlock(ctx, frame.data.messageId, frame.data.blockId)
      return
  }
}

function applyAskFrame(ctx: DirectoryEventInput, frame: EventFrame) {
  switch (frame.event) {
    case "approval.requested":
      upsertSorted(approvalSlot(ctx, frame.data.approval.sessionId), frame.data.approval)
      return
    case "approval.resolved":
      removeSorted(approvalSlot(ctx, frame.data.sessionId), frame.data.approvalId)
      return
    case "question.requested":
      upsertSorted(questionSlot(ctx, frame.data.question.sessionId), frame.data.question)
      return
    case "question.answered":
    case "question.dismissed":
      removeSorted(questionSlot(ctx, frame.data.sessionId), frame.data.questionId)
      return
  }
}

export function applyDirectoryEvent(input: DirectoryEventInput) {
  const frame = input.frame
  if (frame.event === "provisioning.changed" || frame.event === "settings.changed") {
    input.push(input.directory)
    return
  }
  applySessionFrame(input, frame)
  applyMessageFrame(input, frame)
  applyAskFrame(input, frame)
}
