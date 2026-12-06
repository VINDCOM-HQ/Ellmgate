import * as assert from "assert"
import * as os from "os"
import { AgentBridge } from "../panel/agent-bridge"
import type { AgentConnection } from "../panel/agent-server"
import { SESSION_APPROVAL_REFUSED, sendDecision, type DecisionChoice } from "../panel/approval-decision"
import { omittedNotice } from "../panel/attachment-rules"
import type { EngineFrame } from "../panel/protocol"
import { initialState, reduce, type ChatState } from "../webview/store"
import {
  apiPath,
  recordedFixture,
  recordedReply,
  startEngineDouble,
  type EngineDouble,
  type EngineReply,
  type EngineRoute,
  type ReceivedCall,
} from "./engine-double"

const SESSION_ID = "sn_01jcz8k3m5n6p7q8r9s0t00001"
const APPROVAL_ID = "ap_01jcz8k3m5n6p7q8r9s0t00001"
const EVENT_TIMEOUT_MS = 10_000

type Replies = ReadonlyMap<string, EngineReply>

function routeOf(replies: Replies): EngineRoute {
  return (call) => replies.get(`${call.method} ${call.path}`)
}

function bridgeTo(engine: EngineDouble, onEvent: (frame: EngineFrame) => void = () => undefined): AgentBridge {
  const connection: AgentConnection = {
    baseUrl: engine.baseUrl,
    authHeader: "Basic ZWxsbWdhdGU6dGVzdA==",
    directory: os.tmpdir(),
  }
  return new AgentBridge(connection, { onEvent, onStreamError: () => undefined })
}

function calls(engine: EngineDouble): string[] {
  return engine.received().map((call) => `${call.method} ${call.path}`)
}

function decisionsOf(engine: EngineDouble): unknown[] {
  return engine
    .received()
    .filter((call) => call.path === apiPath(`/approvals/${APPROVAL_ID}/decision`))
    .map((call) => (call.body as { decision?: unknown } | undefined)?.decision)
}

async function withEngine<T>(route: EngineRoute, run: (engine: EngineDouble) => Promise<T>): Promise<T> {
  const engine = await startEngineDouble(route)
  try {
    return await run(engine)
  } finally {
    await engine.close()
  }
}

function hostEvent(state: ChatState, frame: EngineFrame): ChatState {
  return reduce(state, { kind: "host", message: { type: "engine.event.received", frame } })
}

function nextEvent(): { readonly onEvent: (frame: EngineFrame) => void; readonly frame: Promise<EngineFrame> } {
  const received: { resolve?: (frame: EngineFrame) => void } = {}
  const frame = new Promise<EngineFrame>((resolve, reject) => {
    received.resolve = resolve
    setTimeout(() => reject(new Error("no engine event arrived")), EVENT_TIMEOUT_MS)
  })
  return { onEvent: (event) => received.resolve?.(event), frame }
}

async function decide(engine: EngineDouble, choice: DecisionChoice) {
  const bridge = bridgeTo(engine)
  const informed: string[] = []
  const failed: string[] = []
  try {
    await sendDecision(choice, {
      send: (next) => bridge.replyPermission(APPROVAL_ID, next.reply, next.message),
      inform: (message) => informed.push(message),
      fail: (message) => failed.push(message),
    })
  } finally {
    bridge.dispose()
  }
  return { informed, failed }
}

async function slashCommandEngine(command: EngineReply): Promise<Replies> {
  return new Map([
    ["GET " + apiPath("/slash-commands"), await recordedReply("listSlashCommands.one")],
    ["POST " + apiPath("/sessions"), await recordedReply("createSession.titled")],
    ["POST " + apiPath(`/sessions/${SESSION_ID}/commands`), command],
    ["POST " + apiPath(`/sessions/${SESSION_ID}/turns`), await recordedReply("startTurn.accepted")],
  ])
}

function approvalRoute(answer: (call: ReceivedCall) => EngineReply): EngineRoute {
  return (call) => (call.path === apiPath(`/approvals/${APPROVAL_ID}/decision`) ? answer(call) : undefined)
}

suite("Ellmgate engine flows in the editor host", () => {
  test("runs a managed console slash command through the engine's command route, as the TUI and Desktop do", async () => {
    const replies = await slashCommandEngine(await recordedReply("runSlashCommand.review"))
    await withEngine(routeOf(replies), async (engine) => {
      const bridge = bridgeTo(engine)
      try {
        await bridge.submitPrompt("/Review src/auth.ts", [])
      } finally {
        bridge.dispose()
      }
      assert.deepStrictEqual(calls(engine), [
        "GET " + apiPath("/slash-commands"),
        "POST " + apiPath("/sessions"),
        "POST " + apiPath(`/sessions/${SESSION_ID}/commands`),
      ])
      const command = engine.received().at(-1)
      assert.deepStrictEqual(command?.body, { commandName: "review", arguments: "src/auth.ts" })
      assert.match(String(command?.headers["x-ellmgate-client"]), /^vscode\/[^;]+; api=1; rev=1$/)
      assert.strictEqual(command?.headers.authorization, "Basic ZWxsbWdhdGU6dGVzdA==")
    })
  })

  test("sends a slash name the engine does not list as an ordinary turn", async () => {
    const replies = await slashCommandEngine(await recordedReply("runSlashCommand.review"))
    await withEngine(routeOf(replies), async (engine) => {
      const bridge = bridgeTo(engine)
      try {
        await bridge.submitPrompt("/unknown src/auth.ts", [])
      } finally {
        bridge.dispose()
      }
      assert.deepStrictEqual(calls(engine), [
        "GET " + apiPath("/slash-commands"),
        "POST " + apiPath("/sessions"),
        "POST " + apiPath(`/sessions/${SESSION_ID}/turns`),
      ])
    })
  })

  test("shows the engine's own text when it refuses to run a managed command", async () => {
    const refusal = {
      status: 403,
      body: { error: { code: "forbidden", message: "Your administrator has not allowed this command.", status: 403 } },
    }
    await withEngine(routeOf(await slashCommandEngine(refusal)), async (engine) => {
      const bridge = bridgeTo(engine)
      try {
        await assert.rejects(bridge.submitPrompt("/review src/auth.ts", []), {
          message: "Your administrator has not allowed this command.",
        })
      } finally {
        bridge.dispose()
      }
    })
  })

  test("tells the person when files attached earlier were left out of a request", async () => {
    const omitted = await recordedFixture("EventFrame.session.attachments.omitted")
    const route: EngineRoute = (call) =>
      call.method === "GET" && call.path === apiPath("/events") ? { status: 200, events: [omitted] } : undefined
    await withEngine(route, async (engine) => {
      const arrival = nextEvent()
      const bridge = bridgeTo(engine, arrival.onEvent)
      try {
        await bridge.start()
        const frame = await arrival.frame
        assert.strictEqual(frame.event, "session.attachments.omitted")
        const state = hostEvent(initialState, frame)
        assert.strictEqual(state.notice, omittedNotice(2))
        assert.ok(
          state.notice?.startsWith("2 files attached earlier in this session were left out of the request"),
          state.notice,
        )
        assert.strictEqual(state.error, undefined)
      } finally {
        bridge.dispose()
      }
    })
  })

  test("names a single left-out file in the singular", () => {
    const frame = {
      event: "session.attachments.omitted",
      workspace: os.tmpdir(),
      data: { sessionId: SESSION_ID, omittedCount: 1 },
    } as EngineFrame
    assert.strictEqual(
      hostEvent(initialState, frame).notice,
      "1 file attached earlier in this session was left out of the request because it is over the attachment limits or can no longer be sent.",
    )
  })

  test("allows once with the administrator notice when the engine refuses a session approval", async () => {
    const forbidden = await recordedReply("decideApproval.always-forbidden")
    const once = await recordedReply("decideApproval.allow-once")
    const route = approvalRoute((call) =>
      (call.body as { decision?: unknown } | undefined)?.decision === "allow_always" ? forbidden : once,
    )
    await withEngine(route, async (engine) => {
      const outcome = await decide(engine, { reply: "allow_always" })
      assert.deepStrictEqual(outcome.informed, [SESSION_APPROVAL_REFUSED])
      assert.strictEqual(
        SESSION_APPROVAL_REFUSED,
        "Your administrator requires approval every time for this action, so it was allowed once. You will be asked again next time.",
      )
      assert.deepStrictEqual(outcome.failed, [])
      assert.deepStrictEqual(decisionsOf(engine), ["allow_always", "allow_once"])
    })
  })

  test("reports any other refused decision without approving anything", async () => {
    const missing = {
      status: 404,
      body: { error: { code: "approval_not_found", message: "This approval is no longer waiting.", status: 404 } },
    }
    await withEngine(
      approvalRoute(() => missing),
      async (engine) => {
        const outcome = await decide(engine, { reply: "allow_always" })
        assert.deepStrictEqual(outcome.informed, [])
        assert.deepStrictEqual(outcome.failed, [
          "Ellmgate could not send your decision: This approval is no longer waiting.",
        ])
        assert.deepStrictEqual(decisionsOf(engine), ["allow_always"])
      },
    )
  })

  test("never turns a refused denial into an approval", async () => {
    const forbidden = await recordedReply("decideApproval.always-forbidden")
    await withEngine(
      approvalRoute(() => forbidden),
      async (engine) => {
        const outcome = await decide(engine, { reply: "deny", message: "use approach B" })
        assert.deepStrictEqual(outcome.informed, [])
        assert.deepStrictEqual(outcome.failed, [
          "Ellmgate could not send your decision: Your administrator requires approval every time",
        ])
        assert.deepStrictEqual(decisionsOf(engine), ["deny"])
      },
    )
  })
})
