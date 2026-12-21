import { describe, expect, test } from "bun:test"
import { connectEngine, type HarnessTriggerRanEvent } from "@ellmgate-ai/sdk"
import { createFakeEngine } from "@ellmgate-ai/sdk/testing"
import {
  earlierTriggers,
  placeEarlier,
  shownTriggers,
  turnAnchors,
  turnOfMessageIn,
  type StoredTrigger,
  type TurnAnchor,
  type TurnResults,
} from "./earlier-triggers"
import { triggerResult, type TriggerResult } from "./trigger-results"

const ROOT = "sn_root"

const at = (millis: number) => new Date(millis).toISOString()

const stored = (overrides: Partial<StoredTrigger> = {}): StoredTrigger => ({
  resultId: "tr_1",
  sessionId: ROOT,
  event: "before_finish",
  action: "run_script",
  name: "lint",
  outcome: "passed",
  createdAt: at(2_000),
  ...overrides,
})

const live = (overrides: Partial<HarnessTriggerRanEvent> = {}): TriggerResult =>
  triggerResult({
    resultId: "tr_1",
    sessionId: ROOT,
    event: "before_finish",
    action: "run_script",
    name: "lint",
    outcome: "passed",
    ...overrides,
  })

const turns: readonly TurnAnchor[] = [
  { id: "mg_1", createdAt: 1_000 },
  { id: "mg_2", createdAt: 3_000 },
  { id: "mg_3", createdAt: 5_000 },
]

const replies: Readonly<Record<string, string>> = { mg_reply_2: "mg_2" }
const turnOfMessage = (messageId: string) =>
  replies[messageId] ?? (turns.some((turn) => turn.id === messageId) ? messageId : undefined)

const place = (entries: readonly StoredTrigger[]) => placeEarlier(earlierTriggers(entries), turns, turnOfMessage)

const keysOf = (book: TurnResults) =>
  Object.fromEntries(Object.entries(book).map(([turnId, results]) => [turnId, results.map((result) => result.key)]))

describe("earlierTriggers", () => {
  test("orders the stored results oldest first, cleans them like live ones and keys them by result id", () => {
    const earlier = earlierTriggers([
      stored({ resultId: "tr_2", createdAt: at(4_000), name: "te‮sts" }),
      stored({ resultId: "tr_1", createdAt: at(2_000), outcome: "failed", exitCode: 1 }),
    ])
    expect(earlier.map((entry) => entry.result.name)).toEqual(["lint", "tests"])
    expect(earlier.map((entry) => entry.result.key)).toEqual(["tr_1", "tr_2"])
    expect(earlier[0]?.result.exitCode).toBe(1)
  })

  test("shares its key with the live result of the same run", () => {
    const [entry] = earlierTriggers([stored()])
    expect(entry?.result.key).toBe(live().key)
  })
})

describe("placeEarlier", () => {
  test("files a result under the turn of the message it ran after", () => {
    expect(keysOf(place([stored({ messageId: "mg_reply_2", createdAt: at(9_000) })]))).toEqual({ mg_2: ["tr_1"] })
  })

  test("files a result whose message is not loaded under the latest turn started at or before it", () => {
    const placed = place([
      stored({ resultId: "tr_1", createdAt: at(3_500), messageId: "mg_sub_agent" }),
      stored({ resultId: "tr_2", createdAt: at(6_000), messageId: "mg_unknown" }),
    ])
    expect(keysOf(placed)).toEqual({ mg_2: ["tr_1"], mg_3: ["tr_2"] })
  })

  test("never puts a result under the latest turn only because its message is unknown", () => {
    expect(keysOf(place([stored({ createdAt: at(1_500), messageId: "mg_sub_agent" })]))).toEqual({ mg_1: ["tr_1"] })
  })

  test("leaves out a result older than every loaded turn", () => {
    expect(place([stored({ createdAt: at(500) })])).toEqual({})
    expect(place([stored({ createdAt: at(500), messageId: "mg_sub_agent" })])).toEqual({})
  })

  test("reads an unparseable time as older than every loaded turn", () => {
    expect(place([stored({ createdAt: "yesterday" })])).toEqual({})
    expect(keysOf(place([stored({ createdAt: "yesterday", messageId: "mg_3" })]))).toEqual({ mg_3: ["tr_1"] })
  })

  test("places nothing while no turn is shown", () => {
    expect(placeEarlier(earlierTriggers([stored()]), [], () => undefined)).toEqual({})
  })

  test("keeps a turn's results oldest first", () => {
    const placed = place([
      stored({ resultId: "tr_2", createdAt: at(3_900), name: "second" }),
      stored({ resultId: "tr_1", createdAt: at(3_100), name: "first" }),
    ])
    expect(placed.mg_2?.map((result) => result.name)).toEqual(["first", "second"])
  })
})

describe("shownTriggers", () => {
  test("shows a result that is both listed and live once, where the list places it", () => {
    const placed = place([stored({ createdAt: at(3_500) })])
    expect(keysOf(shownTriggers(placed, { mg_3: [live()] }))).toEqual({ mg_2: ["tr_1"] })
  })

  test("keeps a live result the list does not hold yet", () => {
    const placed = place([stored({ createdAt: at(3_500) })])
    const book = { mg_3: [live(), live({ resultId: "tr_2" })] }
    expect(keysOf(shownTriggers(placed, book))).toEqual({ mg_2: ["tr_1"], mg_3: ["tr_2"] })
  })

  test("keeps a live result where it arrived when the list cannot place its stored copy", () => {
    const placed = place([stored({ createdAt: at(500) })])
    expect(keysOf(shownTriggers(placed, { mg_3: [live()] }))).toEqual({ mg_3: ["tr_1"] })
  })

  test("puts the listed results of a turn before its live ones", () => {
    const placed = place([stored({ resultId: "tr_1", createdAt: at(5_500) })])
    const book = { mg_3: [live({ resultId: "tr_2" }), live({ resultId: "tr_1" })] }
    expect(keysOf(shownTriggers(placed, book))).toEqual({ mg_3: ["tr_1", "tr_2"] })
  })

  test("shows nothing for turns without results", () => {
    expect(shownTriggers({}, { mg_1: [] })).toEqual({})
  })
})

describe("turnAnchors", () => {
  test("reads each turn's start time in milliseconds", () => {
    expect(turnAnchors([{ id: "mg_1", createdAt: "2026-12-18T01:00:00.000Z" }])).toEqual([
      { id: "mg_1", createdAt: Date.parse("2026-12-18T01:00:00.000Z") },
    ])
  })

  test("never places a result by time under a turn whose time is unparseable", () => {
    const anchors = turnAnchors([{ id: "mg_1", createdAt: "soon" }])
    expect(placeEarlier(earlierTriggers([stored()]), anchors, () => undefined)).toEqual({})
  })
})

describe("turnOfMessageIn", () => {
  const messages = [
    { id: "mg_1", role: "user" as const },
    { id: "mg_reply", role: "assistant" as const, parentId: "mg_1" },
  ]

  test("finds the turn of a prompt or of its reply", () => {
    expect(turnOfMessageIn(messages, "mg_1")).toBe("mg_1")
    expect(turnOfMessageIn(messages, "mg_reply")).toBe("mg_1")
  })

  test("knows no turn for a message that is not loaded", () => {
    expect(turnOfMessageIn(messages, "mg_other")).toBeUndefined()
  })
})

describe("the engine's recorded trigger results", () => {
  const workspace = "/home/dev/projects/atlas"
  const root = "sn_01jcz8k3m5n6p7q8r9s0t00001"
  const prompt = "mg_01jcz8k3m5n6p7q8r9s0t00011"
  const reply = "mg_01jcz8k3m5n6p7q8r9s0t00012"
  const nextPrompt = "mg_01jcz8k3m5n6p7q8r9s0t00013"
  const rootTurns: readonly TurnAnchor[] = [
    { id: prompt, createdAt: Date.parse("2026-12-18T01:29:00.000Z") },
    { id: nextPrompt, createdAt: Date.parse("2026-12-18T01:32:30.000Z") },
  ]
  const rootTurnOf = (messageId: string) =>
    messageId === reply ? prompt : rootTurns.some((turn) => turn.id === messageId) ? messageId : undefined

  async function listed(cases: { listTriggerResults: "some" } | undefined) {
    const engine = createFakeEngine(cases ? { cases } : {})
    const api = connectEngine({ baseUrl: engine.baseUrl, fetch: engine.fetch, workspace })
    return (await api.listTriggerResults({ sessionId: root })).data?.data ?? []
  }

  async function streamed(): Promise<HarnessTriggerRanEvent> {
    const engine = createFakeEngine({ cases: { streamWorkspaceEvents: "trigger-ran" } })
    const api = connectEngine({ baseUrl: engine.baseUrl, fetch: engine.fetch, workspace })
    const { stream } = await api.streamWorkspaceEvents({ sseMaxRetryAttempts: 1 })
    const frame = (await stream.next()).value
    if (!frame || frame.event !== "harness.trigger.ran") throw new Error("the recorded stream lost its trigger event")
    return frame.data
  }

  test("place a sub-agent's results, whose messages are not in the root transcript, by their time", async () => {
    const placed = placeEarlier(earlierTriggers(await listed({ listTriggerResults: "some" })), rootTurns, rootTurnOf)
    expect(placed[prompt]?.map((result) => result.outcome)).toEqual(["failed", "passed", "delegated"])
    expect(placed[prompt]?.map((result) => result.sessionId === root)).toEqual([true, false, true])
    expect(placed[nextPrompt]?.map((result) => result.name)).toEqual(["run-tests"])
  })

  test("show the streamed result that the list also holds once", async () => {
    const placed = placeEarlier(earlierTriggers(await listed({ listTriggerResults: "some" })), rootTurns, rootTurnOf)
    const shown = shownTriggers(placed, { [nextPrompt]: [triggerResult(await streamed())] })
    expect(Object.values(shown).flat()).toHaveLength(4)
    expect(shown[nextPrompt]).toHaveLength(1)
  })

  test("show nothing for a session without results", async () => {
    expect(earlierTriggers(await listed(undefined))).toEqual([])
  })
})
