import * as assert from "assert"
import * as os from "os"
import { AgentBridge } from "../panel/agent-bridge"
import type { AgentConnection } from "../panel/agent-server"
import { EngineRefusalError } from "../panel/engine-v1"
import { HarnessPanel } from "../panel/harness-panel"
import type { EngineFrame, HostToWebviewMessage } from "../panel/protocol"
import { initialState, reduce, type ChatState } from "../webview/store"
import { apiPath, recordedFixture, recordedReply, startEngineDouble, type EngineDouble, type EngineRoute } from "./engine-double"

const SESSION_ID = "sn_01jcz8k3m5n6p7q8r9s0t00001"
const EVENT_TIMEOUT_MS = 10_000

function bridgeTo(engine: EngineDouble, onEvent: (frame: EngineFrame) => void = () => undefined): AgentBridge {
  const connection: AgentConnection = {
    baseUrl: engine.baseUrl,
    authHeader: "Basic ZWxsbWdhdGU6dGVzdA==",
    directory: os.tmpdir(),
  }
  return new AgentBridge(connection, { onEvent, onStreamError: () => undefined })
}

async function withEngine<T>(route: EngineRoute, run: (engine: EngineDouble) => Promise<T>): Promise<T> {
  const engine = await startEngineDouble(route)
  try {
    return await run(engine)
  } finally {
    await engine.close()
  }
}

function host(state: ChatState, message: HostToWebviewMessage): ChatState {
  return reduce(state, { kind: "host", message })
}

function waitFor<T>(check: () => T | undefined): Promise<T> {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const poll = () => {
      const found = check()
      if (found !== undefined) return resolve(found)
      if (Date.now() - started > EVENT_TIMEOUT_MS) return reject(new Error("nothing arrived"))
      setTimeout(poll, 20)
    }
    poll()
  })
}

const open: ChatState = { ...initialState, activeSessionId: SESSION_ID, selectedAgent: "build" }

suite("Persona harness flows in the editor host", () => {
  test("says plainly when the agent does not offer the improvement loop", async () => {
    const unavailable = await recordedReply("startImprovement.unavailable")
    const created = await recordedReply("createSession.titled")
    const route: EngineRoute = (call) => {
      if (call.method === "POST" && call.path === apiPath("/sessions")) return created
      if (call.path === apiPath(`/sessions/${SESSION_ID}/improvements`)) return unavailable
      return undefined
    }
    await withEngine(route, async (engine) => {
      const bridge = bridgeTo(engine)
      const posted: HostToWebviewMessage[] = []
      const harness = new HarnessPanel({ bridge: () => bridge, post: (m) => posted.push(m), focused: () => true, notify: () => undefined })
      try {
        await harness.startImprovement(bridge, { type: "improvement.start", text: "Fix it", context: [], attachments: [] })
      } finally {
        harness.dispose()
        bridge.dispose()
      }
      assert.deepStrictEqual(posted, [{ type: "panel.operation.failed", code: "improvement_unavailable" }])
      const refused = posted.reduce(host, reduce(open, { kind: "improve" }))
      assert.strictEqual(refused.streaming, false)
      assert.match(refused.error ?? "", /not offered/)
      await assert.rejects(bridgeTo(engine).startImprovement("Fix it", []), (error: unknown) =>
        error instanceof EngineRefusalError && error.code === "improvement_unavailable")
    })
  })

  test("shows the open chat's sub-agent tree and cost from the engine", async () => {
    const tree = await recordedReply("listSubAgents.tree")
    const session = await recordedReply("getSession.usage")
    const route: EngineRoute = (call) => {
      if (call.path === apiPath(`/sessions/${SESSION_ID}/sub-agents`)) return tree
      if (call.path === apiPath(`/sessions/${SESSION_ID}`)) return session
      return undefined
    }
    await withEngine(route, async (engine) => {
      const bridge = bridgeTo(engine)
      const posted: HostToWebviewMessage[] = []
      const harness = new HarnessPanel({ bridge: () => bridge, post: (m) => posted.push(m), focused: () => true, notify: () => undefined })
      try {
        harness.open(SESSION_ID)
        await waitFor(() => posted.find((message) => message.type === "session.agents.loaded"))
      } finally {
        harness.dispose()
        bridge.dispose()
      }
      const state = posted.reduce(host, open)
      assert.deepStrictEqual(state.subAgents.map((run) => run.status), ["waiting", "finished", "queued"])
      assert.strictEqual(state.usage?.subtree.costUsd, 0.07)
    })
  })

  test("shows a streamed check result once when the earlier list already holds it", async () => {
    const listed = await recordedReply("listTriggerResults.some")
    const trigger = await recordedFixture("EventFrame.harness.trigger.ran")
    const route: EngineRoute = (call) => {
      if (call.path === apiPath(`/sessions/${SESSION_ID}/trigger-results`)) return listed
      if (call.method === "GET" && call.path === apiPath("/events")) return { status: 200, events: [trigger] }
      return undefined
    }
    await withEngine(route, async (engine) => {
      const frames: EngineFrame[] = []
      const bridge = bridgeTo(engine, (frame) => frames.push(frame))
      const posted: HostToWebviewMessage[] = []
      const harness = new HarnessPanel({ bridge: () => bridge, post: (m) => posted.push(m), focused: () => true, notify: () => undefined })
      try {
        await bridge.start()
        harness.open(SESSION_ID)
        await waitFor(() => posted.find((message) => message.type === "trigger.results.loaded"))
        await waitFor(() => (frames.length >= 1 ? true : undefined))
      } finally {
        harness.dispose()
        bridge.dispose()
      }
      const events = frames.map((frame): HostToWebviewMessage => ({ type: "engine.event.received", frame }))
      const lists = posted.filter((message) => message.type === "trigger.results.loaded")
      const state = [...events, ...lists, ...events].reduce(host, open)
      assert.deepStrictEqual(state.triggerResults.map((result) => result.resultId), [
        "tr_01jcz8k3m5n6p7q8r9s0t00101",
        "tr_01jcz8k3m5n6p7q8r9s0t00102",
        "tr_01jcz8k3m5n6p7q8r9s0t00103",
        "tr_01jcz8k3m5n6p7q8r9s0t00104",
      ])
    })
  })

  test("shows a streamed harness check result in the chat and notifies once for a waiting lesson while unfocused", async () => {
    const trigger = await recordedFixture("EventFrame.harness.trigger.ran")
    const progress = (await recordedFixture("EventFrame.improvement.progress")) as { data: object }
    const lesson = ((await recordedFixture("HarnessLessonList.one")) as { data: object[] }).data[0]
    const waiting = { ...progress, data: { ...progress.data, pendingLesson: { ...lesson, status: "pending" } } }
    const route: EngineRoute = (call) =>
      call.method === "GET" && call.path === apiPath("/events") ? { status: 200, events: [trigger, waiting, waiting] } : undefined
    await withEngine(route, async (engine) => {
      const frames: EngineFrame[] = []
      const notified: string[] = []
      const harness = new HarnessPanel({
        bridge: () => undefined, post: () => undefined, focused: () => false, notify: (text) => notified.push(text),
      })
      const bridge = bridgeTo(engine, (frame) => {
        frames.push(frame)
        harness.onFrame(frame, SESSION_ID)
      })
      try {
        await bridge.start()
        await waitFor(() => (frames.length >= 3 ? true : undefined))
      } finally {
        harness.dispose()
        bridge.dispose()
      }
      const state = frames.reduce((current, frame) => host(current, { type: "engine.event.received", frame }), open)
      assert.deepStrictEqual(state.triggerResults.map((result) => [result.name, result.outcome, result.exitCode]), [
        ["run-tests", "failed", 1],
      ])
      assert.strictEqual(state.improvement?.pendingLesson?.status, "pending")
      assert.strictEqual(notified.length, 1)
    })
  })
})
