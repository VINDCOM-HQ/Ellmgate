import { describe, expect, it } from "bun:test"
import type { EngineFrame, HostToWebviewMessage } from "./protocol"
import { frameSessionIds, SubAgentWatch, type WatchLoad } from "./sub-agent-watch"
import tree from "../../../../packages/sdk/contract/v1/fixtures/SubAgentRunList.tree.json"
import triggerRan from "../../../../packages/sdk/contract/v1/fixtures/EventFrame.harness.trigger.ran.json"
import progress from "../../../../packages/sdk/contract/v1/fixtures/EventFrame.improvement.progress.json"
import { parseEventData } from "./engine-events"
import { zSubAgentRunList } from "@ellmgate-ai/sdk/engine-zod"

const ROOT = "sn_01jcz8k3m5n6p7q8r9s0t00001"
const CHILD = "sn_01jcz8k3m5n6p7q8r9s0t00002"
const OTHER = "sn_01jcz8k3m5n6p7q8r9s0t00099"
const runs = zSubAgentRunList.parse(tree).data

function frame(event: string, data: unknown): EngineFrame {
  const parsed = parseEventData(JSON.stringify({ event, workspace: null, data }))
  if (!parsed) throw new Error(`fixture ${event} does not parse`)
  return parsed
}

function harness(load: WatchLoad) {
  const posted: HostToWebviewMessage[] = []
  const timers: Array<() => void> = []
  const watch = new SubAgentWatch({
    load,
    post: (message) => posted.push(message),
    schedule: (run) => {
      timers.push(run)
      return () => timers.splice(timers.indexOf(run), 1)
    },
  })
  const flush = async () => {
    for (const run of timers.splice(0)) run()
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
  return { watch, posted, timers, flush }
}

const loaded = (sessionId: string) => async () => ({ runs: sessionId === ROOT ? runs : [], usage: null })

describe("SubAgentWatch", () => {
  it("loads the open session's tree and cost at once and posts them", async () => {
    const calls: string[] = []
    const { watch, posted, flush } = harness(async (sessionId) => {
      calls.push(sessionId)
      return loaded(sessionId)()
    })
    watch.open(ROOT)
    await flush()
    expect(calls).toEqual([ROOT])
    expect(posted).toEqual([{ type: "session.agents.loaded", sessionId: ROOT, runs, usage: null }])
  })

  it("posts the open session's title and parent when the load names them", async () => {
    const opened = { id: CHILD, title: "Explore", parentId: ROOT, parentTitle: "Fix it" }
    const { watch, posted, flush } = harness(async () => ({ runs: [], usage: undefined, opened }))
    watch.open(CHILD)
    await flush()
    expect(posted).toEqual([{ type: "session.agents.loaded", sessionId: CHILD, runs: [], opened }])
  })

  it("refetches once, debounced, for a burst of events from sessions in the tree", async () => {
    const calls: string[] = []
    const { watch, timers, flush } = harness(async (sessionId) => {
      calls.push(sessionId)
      return loaded(sessionId)()
    })
    watch.open(ROOT)
    await flush()
    watch.onFrame(frame("session.turn.finished", { sessionId: CHILD }))
    watch.onFrame(frame(triggerRan.event, triggerRan.data))
    watch.onFrame(frame(progress.event, progress.data))
    expect(timers).toHaveLength(1)
    await flush()
    expect(calls).toEqual([ROOT, ROOT])
  })

  it("ignores events of other conversations and events that do not change the tree", async () => {
    const { watch, timers, flush } = harness(loaded(ROOT))
    watch.open(ROOT)
    await flush()
    watch.onFrame(frame("session.turn.finished", { sessionId: OTHER }))
    watch.onFrame(frame("message.deleted", { sessionId: ROOT, messageId: "mg_01jcz8k3m5n6p7q8r9s0t00001" }))
    expect(timers).toEqual([])
  })

  it("drops an answer for a session that is no longer open and stops on a new chat", async () => {
    const answers: Array<(value: Awaited<ReturnType<WatchLoad>>) => void> = []
    const { watch, posted, flush } = harness(() => new Promise((resolve) => answers.push(resolve)))
    watch.open(ROOT)
    await flush()
    watch.open(undefined)
    answers[0]?.({ runs, usage: null })
    await flush()
    expect(posted).toEqual([])
    watch.onFrame(frame("session.turn.finished", { sessionId: ROOT }))
    expect(answers).toHaveLength(1)
  })

  it("posts only what loaded", async () => {
    const { watch, posted, flush } = harness(async () => ({ runs: undefined, usage: undefined }))
    watch.open(ROOT)
    await flush()
    expect(posted).toEqual([{ type: "session.agents.loaded", sessionId: ROOT }])
  })
})

describe("frameSessionIds", () => {
  it("reads every session an event names", () => {
    expect(frameSessionIds(frame(triggerRan.event, triggerRan.data))).toEqual(
      expect.arrayContaining([triggerRan.data.sessionId, triggerRan.data.rootSessionId]),
    )
    const activity = frame("session.activity.changed", { activity: { sessionId: CHILD, status: "idle" } })
    expect(frameSessionIds(activity)).toContain(CHILD)
  })
})
