import { describe, expect, it } from "bun:test"
import { parseHostMessage } from "../panel/protocol"
import { initialState, reduce, type ChatState, type TranscriptMessage } from "./store"
import { zHarnessTriggerRanEvent, zListTriggerResultsResponse } from "@ellmgate-ai/sdk/engine-zod"
import { withEarlierResults } from "./trigger-history"
import { resultsAfter } from "./trigger-results"
import listed from "../../../../packages/sdk/contract/v1/exchanges/listTriggerResults.some.json"
import streamed from "../../../../packages/sdk/contract/v1/exchanges/streamWorkspaceEvents.trigger-ran.json"

const ROOT = "sn_01jcz8k3m5n6p7q8r9s0t00001"
const CHILD = "sn_01jcz8k3m5n6p7q8r9s0t00002"
const GRANDCHILD = "sn_01jcz8k3m5n6p7q8r9s0t00003"
const STRANGER = "sn_01jcz8k3m5n6p7q8r9s0t00099"
const MG_ASK = "mg_01jcz8k3m5n6p7q8r9s0t00011"
const MG_REPLY = "mg_01jcz8k3m5n6p7q8r9s0t00012"
const MG_NEXT = "mg_01jcz8k3m5n6p7q8r9s0t00013"
const at = (time: string) => Date.parse(`2026-12-18T${time}.000Z`)

const stored = zListTriggerResultsResponse.parse(listed.response.body).data
const live = zHarnessTriggerRanEvent.parse(streamed.response.body.data)
const liveId = live.resultId

const transcript: TranscriptMessage[] = [
  { id: MG_ASK, order: 0, role: "user", parts: [], createdAt: at("01:29:00") },
  { id: MG_REPLY, order: 1, role: "assistant", parts: [], createdAt: at("01:31:30") },
]
const open: ChatState = { ...initialState, activeSessionId: ROOT, messages: transcript }

function host(state: ChatState, message: unknown): ChatState {
  const parsed = parseHostMessage(message)
  if (!parsed) throw new Error(`host message does not parse: ${JSON.stringify(message).slice(0, 200)}`)
  return reduce(state, { kind: "host", message: parsed })
}

function ran(state: ChatState, data: unknown, receivedAt = at("01:33:05")): ChatState {
  const message = parseHostMessage({ type: "engine.event.received", frame: { event: "harness.trigger.ran", workspace: null, data } })
  if (!message) throw new Error("trigger event does not parse")
  return reduce(state, { kind: "host", message, receivedAt })
}

const list = (state: ChatState, results: readonly unknown[], sessionId = ROOT) =>
  host(state, { type: "trigger.results.loaded", sessionId, results })

const ids = (state: ChatState) => state.triggerResults.map((result) => result.resultId).sort()
const allIds = stored.map((result) => result.resultId).sort()

function placement(state: ChatState): Record<string, string | undefined> {
  const groups = resultsAfter(state.triggerResults, state.messages)
  return Object.fromEntries(
    state.triggerResults.map((result) => [
      result.resultId,
      [...groups.entries()].find(([, group]) => group.some((entry) => entry.resultId === result.resultId))?.[0],
    ]),
  )
}

describe("one shown set: the stored list and live events, by result id", () => {
  it("(a) shows a live result once when the list already had it", () => {
    const state = ran(list(open, stored), live)
    expect(ids(state)).toEqual(allIds)
  })

  it("(b) shows a listed result once when it arrived live first, and takes the stored placement", () => {
    const shown = ran(open, live)
    expect(ids(shown)).toEqual([liveId])
    const state = list(shown, stored)
    expect(ids(state)).toEqual(allIds)
    expect(state.triggerResults.find((result) => result.resultId === liveId)?.afterMessageId).toBe("mg_01jcz8k3m5n6p7q8r9s0t00021")
  })

  it("(c) keeps a result that arrived while the list was in flight, whether or not the list has it", () => {
    const early = stored.slice(0, 3)
    const state = list(ran(open, live), early)
    expect(ids(state)).toEqual(allIds)
    expect(ids(list(state, stored))).toEqual(allIds)
  })

  it("(d) keeps a live result that a mid-step list is missing", () => {
    const other = { ...live, resultId: "tr_01jcz8k3m5n6p7q8r9s0t00199", name: "typecheck" }
    const state = list(ran(ran(open, live), other), stored)
    expect(ids(state)).toEqual([...allIds, other.resultId].sort())
  })

  it("(e) shows each result once after a reload returns the same ids, and drops nothing a reload leaves out", () => {
    const first = list(open, stored)
    expect(ids(list(first, stored))).toEqual(allIds)
    expect(ids(list(first, stored.slice(2)))).toEqual(allIds)
  })

  it("keeps a live result of a different run with the same check, since its id differs", () => {
    const again = { ...live, resultId: "tr_01jcz8k3m5n6p7q8r9s0t00198" }
    const state = ran(list(open, stored), again, at("01:50:00"))
    expect(state.triggerResults).toHaveLength(stored.length + 1)
  })
})

describe("which live results belong to the open chat", () => {
  const tree = (state: ChatState, sessionId: string, runs: readonly { sessionId: string; parentId: string }[]) =>
    host(state, {
      type: "session.agents.loaded",
      sessionId,
      runs: runs.map((run, index) => ({
        sessionId: run.sessionId, parentId: run.parentId, title: `Sub-agent ${index}`, agent: "explore", status: "running",
        createdAt: "2026-12-18T01:28:00.000Z",
      })),
    })

  it("takes a nested sub-agent's result while that sub-agent's parent is the open chat", () => {
    const child: ChatState = { ...open, activeSessionId: CHILD, messages: [] }
    const known = tree(child, CHILD, [{ sessionId: GRANDCHILD, parentId: CHILD }])
    const nested = { ...live, sessionId: GRANDCHILD, rootSessionId: ROOT }
    expect(ids(ran(known, nested))).toEqual([liveId])
    expect(ids(ran(known, { ...live, sessionId: CHILD, rootSessionId: ROOT }))).toEqual([liveId])
    expect(ran(known, { ...live, sessionId: STRANGER, rootSessionId: ROOT }).triggerResults).toEqual([])
  })

  it("takes the open chat's own results and those naming it as their root, and no other chat's", () => {
    expect(ids(ran(open, live))).toEqual([liveId])
    expect(ran(open, { ...live, sessionId: STRANGER, rootSessionId: STRANGER })).toBe(open)
  })
})

describe("where a result is shown", () => {
  it("puts a sub-agent result whose message is in the sub-agent's transcript under the root's message before it", () => {
    const state = list(open, stored)
    expect(placement(state)).toEqual({
      "tr_01jcz8k3m5n6p7q8r9s0t00101": MG_ASK,
      "tr_01jcz8k3m5n6p7q8r9s0t00102": MG_ASK,
      "tr_01jcz8k3m5n6p7q8r9s0t00103": MG_REPLY,
      "tr_01jcz8k3m5n6p7q8r9s0t00104": MG_REPLY,
    })
  })

  it("does not show a result older than every loaded message, and never puts one at the bottom", () => {
    const later: ChatState = {
      ...open,
      messages: [{ id: MG_NEXT, order: 5, role: "user", parts: [], createdAt: at("01:31:30") }],
    }
    const state = list(later, stored)
    const groups = resultsAfter(state.triggerResults, state.messages)
    expect([...groups.keys()]).toEqual([MG_NEXT])
    expect(groups.get(MG_NEXT)?.map((result) => result.resultId)).toEqual([
      "tr_01jcz8k3m5n6p7q8r9s0t00103", "tr_01jcz8k3m5n6p7q8r9s0t00104",
    ])
  })

  it("treats a time it cannot read as older than every loaded message", () => {
    const [named, unnamed] = [stored[0], { ...stored[1], messageId: undefined }]
    const results = withEarlierResults([], [
      { ...named, createdAt: "not a time" },
      { ...unnamed, createdAt: "not a time" },
    ])
    const groups = resultsAfter(results, transcript)
    expect(groups.get(MG_ASK)?.map((result) => result.resultId)).toEqual([named.resultId])
    expect([...groups.values()].flat()).toHaveLength(1)
  })

  it("places a live result under the latest message when it arrived, and by its time once that message is gone", () => {
    const state = ran(open, live, at("01:33:05"))
    expect(placement(state)).toEqual({ [liveId]: MG_REPLY })
    const reloaded: ChatState = {
      ...state,
      messages: [{ id: MG_NEXT, order: 0, role: "user", parts: [], createdAt: at("01:32:00") }],
    }
    expect(placement(reloaded)).toEqual({ [liveId]: MG_NEXT })
  })
})
