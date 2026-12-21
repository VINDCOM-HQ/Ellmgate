import { describe, expect, test } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import type { EventFrame, HarnessLesson, ImprovementProgressEvent } from "@ellmgate-ai/sdk"
import type { StoredTrigger } from "./earlier-triggers"
import { createSessionHarness, type LessonDecision } from "./use-session-harness"

const ROOT = "sn_root"

const lesson = { id: "ls_1", note: "Run the targeted tests first." } as HarnessLesson

const progress = (overrides: Partial<ImprovementProgressEvent> = {}): EventFrame =>
  ({
    event: "improvement.progress",
    workspace: "/w",
    data: { sessionId: ROOT, loopId: "lp_1", phase: "probing", probes: [], costUsd: 0.1, ceilingUsd: 1, ...overrides },
  }) as EventFrame

const ran = (sessionId: string, rootSessionId?: string, resultId = `tr_${sessionId}_${++ranCount.next}`): EventFrame =>
  ({
    event: "harness.trigger.ran",
    workspace: "/w",
    data: {
      resultId,
      sessionId,
      rootSessionId,
      event: "before_finish",
      action: "run_script",
      name: "lint",
      outcome: "passed",
    },
  }) as EventFrame

const ranCount = { next: 0 }

type Calls = {
  keep?: () => Promise<unknown>
  discard?: () => Promise<unknown>
  list?: (sessionId: string) => Promise<readonly StoredTrigger[]>
}

const TURNS = [
  { id: "mg_1", createdAt: 1_000 },
  { id: "mg_2", createdAt: 3_000 },
]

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

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

function deferred<T>() {
  const gate = { resolve: (_: T) => {}, reject: (_: unknown) => {} }
  const promise = new Promise<T>((resolve, reject) => {
    gate.resolve = resolve
    gate.reject = reject
  })
  return { promise, ...gate }
}

function harness(calls: Calls = {}) {
  const listeners = new Set<(frame: EventFrame) => void>()
  const reconnects = new Set<() => void>()
  const log = { decided: [] as LessonDecision[], gone: 0, failed: 0, sent: [] as string[], listed: [] as string[] }
  const [session, setSession] = createSignal<string | undefined>(ROOT)
  const [turn, setTurn] = createSignal<string | undefined>("mg_1")
  const [tree, setTree] = createSignal<ReadonlySet<string>>(new Set())
  const controller = createRoot(() =>
    createSessionHarness({
      sessionId: session,
      latestTurnId: turn,
      treeSessions: tree,
      turns: () => TURNS,
      turnOfMessage: (messageId) => (TURNS.some((entry) => entry.id === messageId) ? messageId : undefined),
      listTriggers: (sessionId) => {
        log.listed.push(sessionId)
        return calls.list?.(sessionId) ?? Promise.resolve([])
      },
      onReconnect: (handler) => {
        reconnects.add(handler)
        return () => reconnects.delete(handler)
      },
      listen: (handler) => {
        listeners.add(handler)
        return () => listeners.delete(handler)
      },
      lessons: () => ({
        keep: (id) => {
          log.sent.push(`keep:${id}`)
          return calls.keep?.() ?? Promise.resolve()
        },
        discard: (id) => {
          log.sent.push(`discard:${id}`)
          return calls.discard?.() ?? Promise.resolve()
        },
      }),
      onDecided: (decision) => log.decided.push(decision),
      onGone: () => log.gone++,
      onFailed: () => log.failed++,
    }),
  )
  const emit = (frame: EventFrame) => listeners.forEach((listener) => listener(frame))
  const reconnect = () => reconnects.forEach((handler) => handler())
  return { controller, emit, reconnect, log, setSession, setTurn, setTree }
}

const keys = (results: readonly { readonly key: string }[]) => results.map((result) => result.key)

const answersInOrder = (answers: readonly (() => Promise<readonly StoredTrigger[]>)[]) => {
  const calls = { count: 0 }
  return () => answers[Math.min(calls.count++, answers.length - 1)]?.() ?? Promise.resolve([])
}

describe("live trigger results", () => {
  test("file the open conversation's results under its latest turn", () => {
    const { controller, emit, setTurn } = harness()
    emit(ran(ROOT))
    emit(ran("sn_child", ROOT))
    setTurn("mg_2")
    emit(ran(ROOT))
    expect(controller.triggersFor("mg_1")).toHaveLength(2)
    expect(controller.triggersFor("mg_2")).toHaveLength(1)
  })

  test("leave another conversation's results out", () => {
    const { controller, emit } = harness()
    emit(ran("sn_other"))
    emit(ran("sn_child", "sn_other"))
    expect(controller.triggersFor("mg_1")).toHaveLength(0)
  })

  test("show a sub-agent's own results when the sub-agent is the open session, and not its parent's", () => {
    const { controller, emit, setSession } = harness()
    setSession("sn_child")
    emit(ran("sn_child", ROOT))
    emit(ran(ROOT))
    expect(controller.triggersFor("mg_1")).toHaveLength(1)
  })

  test("show the results of the open sub-agent's own sub-agents through the tree it holds", () => {
    const { controller, emit, setSession, setTree } = harness()
    setSession("sn_child")
    emit(ran("sn_grandchild", ROOT))
    setTree(new Set(["sn_grandchild"]))
    emit(ran("sn_grandchild", ROOT))
    expect(controller.triggersFor("mg_1")).toHaveLength(1)
  })

  test("show a result that is streamed twice once", () => {
    const { controller, emit } = harness()
    emit(ran(ROOT, undefined, "tr_9"))
    emit(ran(ROOT, undefined, "tr_9"))
    expect(keys(controller.triggersFor("mg_1"))).toEqual(["tr_9"])
  })

  test("show two runs of the same check with the same outcome twice", async () => {
    const { controller, emit, reconnect, setTurn } = harness({
      list: answersInOrder([async () => [], async () => [stored({ resultId: "tr_a", createdAt: at(3_500) })]]),
    })
    await settle()
    setTurn("mg_2")
    emit(ran(ROOT, undefined, "tr_a"))
    emit(ran(ROOT, undefined, "tr_b"))
    reconnect()
    await settle()
    expect(keys(controller.triggersFor("mg_2"))).toEqual(["tr_a", "tr_b"])
  })
})

describe("listed and live trigger results", () => {
  test("show a reopened chat's stored results under the turns they followed", async () => {
    const { controller, log } = harness({
      list: async () => [
        stored({ messageId: "mg_1" }),
        stored({ resultId: "tr_2", createdAt: at(3_500), name: "tests" }),
      ],
    })
    await settle()
    expect(log.listed).toEqual([ROOT])
    expect(controller.triggersFor("mg_1").map((result) => result.name)).toEqual(["lint"])
    expect(controller.triggersFor("mg_2").map((result) => result.name)).toEqual(["tests"])
  })

  test("show a result listed before it arrives live once", async () => {
    const { controller, emit, setTurn } = harness({ list: async () => [stored({ createdAt: at(3_500) })] })
    await settle()
    setTurn("mg_2")
    emit(ran(ROOT, undefined, "tr_1"))
    emit(ran(ROOT, undefined, "tr_2"))
    expect(keys(controller.triggersFor("mg_2"))).toEqual(["tr_1", "tr_2"])
  })

  test("show a result that arrived live before the list was asked for once", async () => {
    const { controller, emit, reconnect, setTurn } = harness({
      list: answersInOrder([async () => [], async () => [stored({ createdAt: at(3_500) })]]),
    })
    await settle()
    setTurn("mg_2")
    emit(ran(ROOT, undefined, "tr_1"))
    reconnect()
    await settle()
    expect(keys(controller.triggersFor("mg_2"))).toEqual(["tr_1"])
  })

  test("show a result that arrives live while the list is in flight once", async () => {
    const answer = deferred<readonly StoredTrigger[]>()
    const { controller, emit, setTurn } = harness({ list: () => answer.promise })
    setTurn("mg_2")
    emit(ran(ROOT, undefined, "tr_1"))
    answer.resolve([stored({ createdAt: at(3_500) })])
    await settle()
    expect(keys(controller.triggersFor("mg_2"))).toEqual(["tr_1"])
  })

  test("keep a live result that a list read mid-step does not hold", async () => {
    const { controller, emit, reconnect, setTurn } = harness({
      list: answersInOrder([async () => [], async () => [stored({ createdAt: at(3_500) })]]),
    })
    await settle()
    setTurn("mg_2")
    emit(ran(ROOT, undefined, "tr_1"))
    emit(ran(ROOT, undefined, "tr_2"))
    reconnect()
    await settle()
    expect(keys(controller.triggersFor("mg_2"))).toEqual(["tr_1", "tr_2"])
  })

  test("show each result once when a reload returns the same results", async () => {
    const both = async () => [stored({ createdAt: at(3_500) }), stored({ resultId: "tr_2", createdAt: at(3_600) })]
    const { controller, emit, reconnect, log, setTurn } = harness({ list: both })
    await settle()
    setTurn("mg_2")
    emit(ran(ROOT, undefined, "tr_2"))
    reconnect()
    await settle()
    expect(log.listed).toEqual([ROOT, ROOT])
    expect(keys(controller.triggersFor("mg_2"))).toEqual(["tr_1", "tr_2"])
  })

  test("drop a list answer for a chat that is no longer open", async () => {
    const answer = deferred<readonly StoredTrigger[]>()
    const { controller, setSession } = harness({
      list: (sessionId) => (sessionId === ROOT ? answer.promise : Promise.resolve([])),
    })
    setSession("sn_other")
    await settle()
    answer.resolve([stored({ messageId: "mg_1" })])
    await settle()
    expect(controller.triggersFor("mg_1")).toHaveLength(0)
  })

  test("drop an older list answer that arrives after a newer one", async () => {
    const older = deferred<readonly StoredTrigger[]>()
    const newer = deferred<readonly StoredTrigger[]>()
    const { controller, setSession } = harness({
      list: answersInOrder([() => older.promise, async () => [], () => newer.promise]),
    })
    setSession("sn_other")
    setSession(ROOT)
    newer.resolve([stored({ resultId: "tr_new", messageId: "mg_1" })])
    await settle()
    older.resolve([stored({ resultId: "tr_old", messageId: "mg_1" })])
    await settle()
    expect(keys(controller.triggersFor("mg_1"))).toEqual(["tr_new"])
  })

  test("keep the live results when the list fails", async () => {
    const answer = deferred<readonly StoredTrigger[]>()
    const { controller, emit } = harness({ list: () => answer.promise })
    emit(ran(ROOT))
    answer.reject(new Error("offline"))
    await settle()
    expect(controller.triggersFor("mg_1")).toHaveLength(1)
  })

  test("keep the listed results when a reload fails", async () => {
    const { controller, reconnect } = harness({
      list: answersInOrder([async () => [stored({ messageId: "mg_1" })], () => Promise.reject(new Error("offline"))]),
    })
    await settle()
    reconnect()
    await settle()
    expect(controller.triggersFor("mg_1")).toHaveLength(1)
  })
})

describe("improvement progress", () => {
  test("shows the open conversation's loop", () => {
    const { controller, emit, setSession } = harness()
    emit(progress())
    expect(controller.loop()?.phase).toBe("probing")
    setSession("sn_other")
    expect(controller.loop()).toBeUndefined()
  })

  test("reports a loop running in the open chat until it finishes", () => {
    const { controller, emit, setSession } = harness()
    expect(controller.loopRunning()).toBe(false)
    emit(progress())
    expect(controller.loopRunning()).toBe(true)
    setSession("sn_other")
    expect(controller.loopRunning()).toBe(false)
    setSession(ROOT)
    emit(progress({ phase: "finished" }))
    expect(controller.loopRunning()).toBe(false)
  })

  test("hides a loop the person dismissed", () => {
    const { controller, emit } = harness()
    emit(progress({ phase: "finished" }))
    controller.dismissLoop("lp_1")
    expect(controller.loop()).toBeUndefined()
  })
})

describe("pending lesson", () => {
  test("keeps the lesson and stops offering it", async () => {
    const { controller, emit, log } = harness()
    emit(progress({ phase: "finished", pendingLesson: lesson }))
    expect(controller.pendingLesson()?.id).toBe("ls_1")
    await controller.decide(lesson, "keep")
    expect(log.sent).toEqual(["keep:ls_1"])
    expect(log.decided).toEqual(["keep"])
    expect(controller.pendingLesson()).toBeUndefined()
  })

  test("discards the lesson", async () => {
    const { controller, emit, log } = harness()
    emit(progress({ phase: "finished", pendingLesson: lesson }))
    await controller.decide(lesson, "discard")
    expect(log.sent).toEqual(["discard:ls_1"])
    expect(controller.pendingLesson()).toBeUndefined()
  })

  test("drops a lesson that is no longer waiting", async () => {
    const gone = { error: { code: "not_found", message: "Not found" } }
    const { controller, emit, log } = harness({ keep: () => Promise.reject(gone) })
    emit(progress({ phase: "finished", pendingLesson: lesson }))
    await controller.decide(lesson, "keep")
    expect(log.gone).toBe(1)
    expect(controller.pendingLesson()).toBeUndefined()
  })

  test("keeps offering the lesson when the answer could not be sent", async () => {
    const { controller, emit, log } = harness({ discard: () => Promise.reject(new Error("offline")) })
    emit(progress({ phase: "finished", pendingLesson: lesson }))
    await controller.decide(lesson, "discard")
    expect(log.failed).toBe(1)
    expect(controller.pendingLesson()?.id).toBe("ls_1")
    expect(controller.deciding()).toBeUndefined()
  })

  test("sends one answer at a time", async () => {
    const gate = { release: () => {} }
    const { controller, emit, log } = harness({
      keep: () => new Promise((resolve) => (gate.release = () => resolve(undefined))),
    })
    emit(progress({ phase: "finished", pendingLesson: lesson }))
    const first = controller.decide(lesson, "keep")
    await controller.decide(lesson, "discard")
    gate.release()
    await first
    expect(log.sent).toEqual(["keep:ls_1"])
  })
})
