import { describe, expect, test } from "bun:test"
import {
  type AgentSession,
  type EventFrame,
  type MessageBlock,
  type SessionMessage,
  type Workspace,
  timestampOf,
} from "@ellmgate-ai/sdk"
import { createStore } from "solid-js/store"
import type { State } from "./types"
import { applyDirectoryEvent, applyGlobalEvent } from "./event-reducer"
import { createDirectoryState } from "./directory-state"

const WORKSPACE = "/tmp"

const session = (input: { id: string; createdAt?: number; parentId?: string; archivedAt?: number }) =>
  ({
    id: input.id,
    parentId: input.parentId,
    createdAt: timestampOf(input.createdAt ?? 1),
    updatedAt: timestampOf(input.createdAt ?? 1),
    archivedAt: input.archivedAt === undefined ? undefined : timestampOf(input.archivedAt),
  }) as AgentSession

const prompt = (id: string, sessionId: string, order: number, blocks?: MessageBlock[]) =>
  ({
    id,
    sessionId,
    role: "user",
    order,
    createdAt: timestampOf(1),
    agent: "build",
    model: { providerId: "openai", modelId: "gpt" },
    blocks,
  }) as SessionMessage

const text = (id: string, messageId: string, order: number, value = id) =>
  ({ id, sessionId: "sn_1", messageId, order, type: "text", text: value }) as MessageBlock

const baseState = (input: Partial<State> = {}): State => ({
  ...createDirectoryState({ localMeta: undefined, iconOverride: undefined, repo: undefined }),
  status: "complete",
  limit: 10,
  ...input,
})

function directory(state: State) {
  const [store, setStore] = createStore(state)
  const pushes: string[] = []
  const apply = (frame: EventFrame) =>
    applyDirectoryEvent({ frame, store, setStore, push: (target) => void pushes.push(target), directory: WORKSPACE })
  return { store, apply, pushes }
}

const frame = (value: EventFrame) => value

describe("applyGlobalEvent", () => {
  test("upserts a changed workspace in id order", () => {
    const project = [{ id: "a" }, { id: "c" }] as Workspace[]
    const refreshes: number[] = []
    applyGlobalEvent({
      frame: frame({
        event: "workspace.changed",
        workspace: null,
        data: { workspace: { id: "b" } as Workspace },
      }),
      project,
      refresh: () => void refreshes.push(1),
      setGlobalProject(next) {
        if (typeof next === "function") next(project)
      },
    })
    expect(project.map((x) => x.id)).toEqual(["a", "b", "c"])
    expect(refreshes).toEqual([])
  })

  test("refreshes on provisioning and settings changes", () => {
    const refreshes: string[] = []
    for (const event of ["provisioning.changed", "settings.changed"] as const) {
      applyGlobalEvent({
        frame: frame({ event, workspace: null, data: {} }),
        project: [],
        refresh: () => void refreshes.push(event),
        setGlobalProject() {},
      })
    }
    expect(refreshes).toEqual(["provisioning.changed", "settings.changed"])
  })

  test("announces only provisioning changes so the shell re-reads its managed log level", () => {
    const announced: string[] = []
    for (const event of ["provisioning.changed", "settings.changed"] as const) {
      applyGlobalEvent({
        frame: frame({ event, workspace: null, data: {} }),
        project: [],
        refresh: () => undefined,
        provisioningChanged: () => void announced.push(event),
        setGlobalProject() {},
      })
    }
    expect(announced).toEqual(["provisioning.changed"])
  })
})

describe("applyDirectoryEvent", () => {
  test("opens root sessions newest first and counts only roots", () => {
    const { store, apply } = directory(baseState({ session: [session({ id: "sn_b", createdAt: 1 })], sessionTotal: 1 }))
    apply(
      frame({
        event: "session.opened",
        workspace: WORKSPACE,
        data: { session: session({ id: "sn_a", createdAt: 2 }) },
      }),
    )
    expect(store.session.map((x) => x.id)).toEqual(["sn_a", "sn_b"])
    expect(store.sessionTotal).toBe(2)
    apply(
      frame({
        event: "session.opened",
        workspace: WORKSPACE,
        data: { session: session({ id: "sn_c", createdAt: 3, parentId: "sn_a" }) },
      }),
    )
    expect(store.sessionTotal).toBe(2)
  })

  test("records the hold of a session the organisation's policy stopped", () => {
    const { store, apply } = directory(baseState({ session: [session({ id: "sn_held" })], sessionTotal: 1 }))
    const hold = {
      class: "file_delete" as const,
      heldAt: timestampOf(5),
      reason: "session_limit" as const,
      acknowledgementRequired: true,
    }
    apply(frame({ event: "session.policy_blocked", workspace: WORKSPACE, data: { sessionId: "sn_held", hold } }))
    expect(store.session[0]?.policyHold).toEqual(hold)
    apply(frame({ event: "session.policy_blocked", workspace: WORKSPACE, data: { sessionId: "sn_unknown", hold } }))
    expect(store.session.map((entry) => entry.id)).toEqual(["sn_held"])
  })

  test("cleans session caches when a session is archived", () => {
    const message = prompt("mg_1", "sn_1", 0)
    const { store, apply } = directory(
      baseState({
        session: [session({ id: "sn_1", createdAt: 2 }), session({ id: "sn_2" })],
        sessionTotal: 2,
        message: { sn_1: [message] },
        block: { [message.id]: [text("bk_1", message.id, 0)] },
        session_diff: { sn_1: [] },
        todo: { sn_1: [] },
        permission: { sn_1: [] },
        question: { sn_1: [] },
        session_status: { sn_1: { sessionId: "sn_1", status: "busy" } },
      }),
    )
    apply(
      frame({
        event: "session.changed",
        workspace: WORKSPACE,
        data: { session: session({ id: "sn_1", archivedAt: 10 }) },
      }),
    )
    expect(store.session.map((x) => x.id)).toEqual(["sn_2"])
    expect(store.sessionTotal).toBe(1)
    expect(store.message.sn_1).toBeUndefined()
    expect(store.block[message.id]).toBeUndefined()
    expect(store.session_diff.sn_1).toBeUndefined()
    expect(store.todo.sn_1).toBeUndefined()
    expect(store.permission.sn_1).toBeUndefined()
    expect(store.question.sn_1).toBeUndefined()
    expect(store.session_status.sn_1).toBeUndefined()
  })

  test("drops a session the engine removed, such as one past the local retention period", () => {
    const message = prompt("mg_1", "sn_old", 0)
    const { store, apply } = directory(
      baseState({
        session: [session({ id: "sn_old", createdAt: 1 }), session({ id: "sn_new", createdAt: 2 })],
        sessionTotal: 2,
        message: { sn_old: [message] },
        block: { [message.id]: [text("bk_1", message.id, 0)] },
      }),
    )
    apply(frame({ event: "session.removed", workspace: WORKSPACE, data: { session: session({ id: "sn_old" }) } }))
    expect(store.session.map((x) => x.id)).toEqual(["sn_new"])
    expect(store.sessionTotal).toBe(1)
    expect(store.message.sn_old).toBeUndefined()
    expect(store.block[message.id]).toBeUndefined()
  })

  test("orders messages and blocks by order, not by id", () => {
    const { store, apply } = directory(baseState())
    apply(frame({ event: "message.changed", workspace: WORKSPACE, data: { message: prompt("mg_z", "sn_1", 0) } }))
    apply(frame({ event: "message.changed", workspace: WORKSPACE, data: { message: prompt("mg_a", "sn_1", 1) } }))
    expect(store.message.sn_1?.map((x) => x.id)).toEqual(["mg_z", "mg_a"])
    apply(frame({ event: "message.block.changed", workspace: WORKSPACE, data: { block: text("bk_z", "mg_a", 1) } }))
    apply(frame({ event: "message.block.changed", workspace: WORKSPACE, data: { block: text("bk_a", "mg_a", 0) } }))
    apply(
      frame({
        event: "message.block.changed",
        workspace: WORKSPACE,
        data: { block: text("bk_z", "mg_a", 1, "grown"), textDelta: "n" },
      }),
    )
    expect(store.block.mg_a?.map((x) => x.id)).toEqual(["bk_a", "bk_z"])
    expect(store.block.mg_a?.[1]).toMatchObject({ text: "grown" })
  })

  test("stores message blocks separately from the message", () => {
    const { store, apply } = directory(baseState())
    const blocks = [text("bk_2", "mg_1", 2), text("bk_1", "mg_1", 1)]
    apply(
      frame({ event: "message.changed", workspace: WORKSPACE, data: { message: prompt("mg_1", "sn_1", 0, blocks) } }),
    )
    expect(store.message.sn_1?.[0]?.blocks).toBeUndefined()
    expect(store.block.mg_1?.map((x) => x.id)).toEqual(["bk_1", "bk_2"])
  })

  test("removes deleted messages and blocks", () => {
    const { store, apply } = directory(
      baseState({
        message: { sn_1: [prompt("mg_1", "sn_1", 0)] },
        block: { mg_1: [text("bk_1", "mg_1", 0), text("bk_2", "mg_1", 1)] },
      }),
    )
    apply(
      frame({
        event: "message.block.deleted",
        workspace: WORKSPACE,
        data: { sessionId: "sn_1", messageId: "mg_1", blockId: "bk_1" },
      }),
    )
    expect(store.block.mg_1?.map((x) => x.id)).toEqual(["bk_2"])
    apply(frame({ event: "message.deleted", workspace: WORKSPACE, data: { sessionId: "sn_1", messageId: "mg_1" } }))
    expect(store.message.sn_1).toEqual([])
    expect(store.block.mg_1).toBeUndefined()
  })

  test("tracks approvals and questions until they are resolved", () => {
    const { store, apply } = directory(baseState())
    apply(
      frame({
        event: "approval.requested",
        workspace: WORKSPACE,
        data: {
          approval: {
            id: "ap_1",
            sessionId: "sn_1",
            permission: "edit",
            patterns: [],
            metadata: { mcp: false, severity: "normal", sessionApproval: false },
            alwaysPatterns: [],
          },
        },
      }),
    )
    apply(
      frame({
        event: "question.requested",
        workspace: WORKSPACE,
        data: { question: { id: "qn_1", sessionId: "sn_1", items: [] } },
      }),
    )
    expect(store.permission.sn_1?.map((x) => x.id)).toEqual(["ap_1"])
    expect(store.question.sn_1?.map((x) => x.id)).toEqual(["qn_1"])
    apply(
      frame({
        event: "approval.resolved",
        workspace: WORKSPACE,
        data: { sessionId: "sn_1", approvalId: "ap_1", decision: "allow_once" },
      }),
    )
    apply(
      frame({
        event: "question.dismissed",
        workspace: WORKSPACE,
        data: { sessionId: "sn_1", questionId: "qn_1" },
      }),
    )
    expect(store.permission.sn_1).toEqual([])
    expect(store.question.sn_1).toEqual([])
  })

  test("records session activity and plan items", () => {
    const { store, apply } = directory(baseState())
    apply(
      frame({
        event: "session.activity.changed",
        workspace: WORKSPACE,
        data: { activity: { sessionId: "sn_1", status: "busy" } },
      }),
    )
    apply(
      frame({
        event: "session.plan.changed",
        workspace: WORKSPACE,
        data: { sessionId: "sn_1", items: [{ id: "p1", content: "x", status: "pending", priority: "high" }] },
      }),
    )
    expect(store.session_status.sn_1?.status).toBe("busy")
    expect(store.todo.sn_1?.map((x) => x.id)).toEqual(["p1"])
  })

  test("reloads the directory when provisioning or settings change", () => {
    const { apply, pushes } = directory(baseState())
    apply(frame({ event: "provisioning.changed", workspace: WORKSPACE, data: {} }))
    apply(frame({ event: "settings.changed", workspace: WORKSPACE, data: {} }))
    expect(pushes).toEqual([WORKSPACE, WORKSPACE])
  })
})
