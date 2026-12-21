import { describe, expect, test } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import type { EventFrame, SubAgentRun } from "@ellmgate-ai/sdk"
import { createSubAgentTree } from "./use-sub-agent-tree"

const ROOT = "sn_root"

const run = (sessionId: string): SubAgentRun => ({
  sessionId,
  parentId: ROOT,
  title: sessionId,
  status: "running",
  createdAt: "2026-12-18T01:00:00.000Z",
})

const frame = (event: string, data: unknown) => ({ event, workspace: "/w", data }) as EventFrame

const settle = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms))

function harness(answers: (id: string) => Promise<SubAgentRun[]>) {
  const listeners = new Set<(frame: EventFrame) => void>()
  const calls: string[] = []
  const [session, setSession] = createSignal<string | undefined>(ROOT)
  const tree = createRoot(() =>
    createSubAgentTree({
      sessionId: session,
      list: (id) => {
        calls.push(id)
        return answers(id)
      },
      listen: (handler) => {
        listeners.add(handler)
        return () => listeners.delete(handler)
      },
      delayMs: 1,
    }),
  )
  const emit = (value: EventFrame) => listeners.forEach((listener) => listener(value))
  return { tree, calls, emit, setSession }
}

describe("createSubAgentTree", () => {
  test("loads the open session's sub-agents", async () => {
    const { tree, calls } = harness(async () => [run("sn_a")])
    await settle()
    expect(calls).toEqual([ROOT])
    expect(tree.runs().map((entry) => entry.sessionId)).toEqual(["sn_a"])
  })

  test("refetches once for a burst of events in the tree", async () => {
    const { calls, emit } = harness(async () => [run("sn_a")])
    await settle()
    emit(frame("session.turn.finished", { sessionId: "sn_a" }))
    emit(frame("session.activity.changed", { activity: { sessionId: "sn_a" } }))
    emit(frame("approval.resolved", { sessionId: ROOT, approvalId: "ap" }))
    await settle(10)
    expect(calls).toEqual([ROOT, ROOT])
  })

  test("leaves the tree alone for another conversation's events", async () => {
    const { calls, emit } = harness(async () => [run("sn_a")])
    await settle()
    emit(frame("session.turn.finished", { sessionId: "sn_elsewhere" }))
    await settle(10)
    expect(calls).toEqual([ROOT])
  })

  test("drops an answer that arrives after the person moved to another chat", async () => {
    const gates: Record<string, () => void> = {}
    const { tree, setSession } = harness(
      (id) => new Promise((resolve) => (gates[id] = () => resolve([run(`${id}_child`)]))),
    )
    await settle()
    setSession("sn_next")
    await settle()
    gates.sn_next?.()
    await settle()
    gates[ROOT]?.()
    await settle()
    expect(tree.runs().map((entry) => entry.sessionId)).toEqual(["sn_next_child"])
  })

  test("shows an empty tree when the engine cannot list sub-agents", async () => {
    const { tree } = harness(() => Promise.reject(new Error("not_found")))
    await settle()
    expect(tree.runs()).toEqual([])
  })

  test("shows nothing without an open session", async () => {
    const { tree, calls, setSession } = harness(async () => [run("sn_a")])
    await settle()
    setSession(undefined)
    await settle()
    expect(tree.runs()).toEqual([])
    expect(calls).toEqual([ROOT])
  })
})
