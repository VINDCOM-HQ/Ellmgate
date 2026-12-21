import { describe, expect, it } from "bun:test"
import { connectEngine } from "../engine-client.js"
import { engineRefusalOf } from "../engine-refusal.js"
import { REQUEST_ID_HEADER, isUuidV7, uuidV7 } from "../request-id.js"
import { createFakeEngine, FAKE_ENGINE_URL } from "./fake-engine.js"
import { loadRecordedExchanges, loadRouteCatalog, type RecordedExchange } from "./recorded-exchanges.js"

const catalog = loadRouteCatalog()
const exchanges = loadRecordedExchanges()

function withoutRequestId(body: unknown): unknown {
  if (typeof body !== "object" || body === null || !("error" in body)) return body
  const { error } = body
  if (typeof error !== "object" || error === null || !("requestId" in error)) return body
  const { requestId: _requestId, ...rest } = error
  return { ...body, error: rest }
}

function routeFor(operationId: string) {
  const route = catalog.find((entry) => entry.operationId === operationId)
  if (!route) throw new Error(`unknown operation ${operationId}`)
  return route
}

function requestFor(exchange: RecordedExchange): Request {
  const route = routeFor(exchange.operationId)
  const filled = Object.entries(exchange.request.pathParams ?? {}).reduce(
    (current, [name, value]) => current.replace(`{${name}}`, encodeURIComponent(value)),
    route.path,
  )
  const query = new URLSearchParams(exchange.request.query ?? {}).toString()
  const withQuery = new URL(query === "" ? filled : `${filled}?${query}`, FAKE_ENGINE_URL)
  const body = exchange.request.body === undefined ? undefined : JSON.stringify(exchange.request.body)
  return new Request(withQuery, {
    method: route.method,
    headers: { ...exchange.request.headers, ...(body ? { "content-type": "application/json" } : {}) },
    body,
  })
}

const servable = exchanges.filter((entry) => entry.response.status >= 200)
const v1Header = /api=1; rev=1$/

describe("recorded-payload fake engine", () => {
  const replayable = servable.filter((entry) => v1Header.test(entry.request.headers["x-ellmgate-client"] ?? ""))

  it("has recorded exchanges to replay", () => {
    expect(replayable.length).toBeGreaterThan(80)
  })

  for (const exchange of replayable) {
    it(`replays the recorded exchange ${exchange.name}`, async () => {
      const engine = createFakeEngine({ cases: { [exchange.operationId]: exchange.case } })
      const response = await engine.handle(requestFor(exchange))
      expect(response.status).toBe(exchange.response.status)
      const text = await response.text()
      if (exchange.response.body === undefined) expect(text).toBe("")
      if (response.headers.get("content-type")?.startsWith("application/json")) {
        expect(withoutRequestId(JSON.parse(text))).toEqual(exchange.response.body)
      }
      expect(engine.received()[0]?.operationId).toBe(exchange.operationId)
    })
  }

  it("serves a success case by default for every operation in the catalog", async () => {
    const engine = createFakeEngine()
    const defaults = exchanges.filter((entry) => entry.response.status >= 200 && entry.response.status < 400)
    const operations = new Set([...defaults.map((entry) => entry.operationId), "attachTerminal"])
    expect(catalog.filter((route) => !operations.has(route.operationId)).map((route) => route.operationId)).toEqual([])
    const result = await connectEngine({ baseUrl: engine.baseUrl, fetch: engine.fetch }).listSessions()
    expect(result.response?.status).toBe(200)
    expect(result.data).toBeDefined()
  })

  it("answers 409 like the engine when the client header is missing or too new", async () => {
    const engine = createFakeEngine()
    const missing = await engine.handle(new Request(`${FAKE_ENGINE_URL}/api/v1/system/health`))
    expect(missing.status).toBe(409)
    expect(engineRefusalOf(await missing.json(), 409).code).toBe("client_api_unsupported")
    const tooNew = await engine.handle(
      new Request(`${FAKE_ENGINE_URL}/api/v1/system/health`, {
        headers: { "x-ellmgate-client": "tui/0.1.0; api=1; rev=9" },
      }),
    )
    expect(tooNew.status).toBe(409)
    expect(tooNew.headers.get("x-ellmgate-error-code")).toBe("engine_update_required")
    const otherApi = await engine.handle(
      new Request(`${FAKE_ENGINE_URL}/api/v1/system/health`, {
        headers: { "x-ellmgate-client": "tui/0.1.0; api=2; rev=1" },
      }),
    )
    expect(engineRefusalOf(await otherApi.json(), 409).code).toBe("client_api_unsupported")
  })

  it("refuses a relative or traversing workspace on workspace routes", async () => {
    const engine = createFakeEngine()
    const api = (workspace: string) => connectEngine({ baseUrl: engine.baseUrl, fetch: engine.fetch, workspace })
    for (const workspace of ["relative/path", "/srv/../etc", "/a\0b"]) {
      const result = await api(workspace).listSessions()
      expect(result.response?.status).toBe(400)
      expect(engineRefusalOf(result.error, 400).code).toBe("invalid_workspace")
    }
    expect((await api("/home/dev/projects/atlas").listSessions()).response?.status).toBe(200)
  })

  it("answers not_found for paths outside v1", async () => {
    const engine = createFakeEngine()
    for (const legacy of ["/session", "/global/health", "/config", "/event"]) {
      const response = await engine.fetch(`${engine.baseUrl}${legacy}`, {
        headers: { "x-ellmgate-client": "desktop/0.1.0; api=1; rev=1" },
      })
      expect(response.status).toBe(404)
      expect(engineRefusalOf(await response.json(), 404).code).toBe("not_found")
    }
  })

  it("replays the pending questions and approvals a sub-agent raised, labelled with the agent", async () => {
    const engine = createFakeEngine({ cases: { listQuestions: "sub-agent", listApprovalRequests: "sub-agent" } })
    const api = connectEngine({ baseUrl: engine.baseUrl, fetch: engine.fetch, workspace: "/home/dev/projects/atlas" })
    const labels = { rootSessionId: "sn_01jcz8k3m5n6p7q8r9s0t00001", agent: "explore" }
    const questions = await api.listQuestions()
    const approvals = await api.listApprovalRequests()
    expect(questions.data?.data[0]).toMatchObject({ sessionId: "sn_01jcz8k3m5n6p7q8r9s0t00002", ...labels })
    expect(approvals.data?.data[0]).toMatchObject({ sessionId: "sn_01jcz8k3m5n6p7q8r9s0t00002", ...labels })
  })

  it("replays the sub-agent tree, its cost and the harness labels for the clients", async () => {
    const engine = createFakeEngine({
      cases: { listApprovalRequests: "with-harness-check", listQuestions: "with-harness-check", getSession: "usage" },
    })
    const api = connectEngine({ baseUrl: engine.baseUrl, fetch: engine.fetch, workspace: "/home/dev/projects/atlas" })
    const root = "sn_01jcz8k3m5n6p7q8r9s0t00001"
    const tree = await api.listSubAgents({ sessionId: root })
    expect(tree.data?.data.map((run) => [run.parentId === root, run.status])).toEqual([
      [true, "waiting"],
      [false, "finished"],
      [true, "queued"],
    ])
    expect(tree.data?.data[2]?.probe).toEqual({ loopId: "lp_0123456789abcdef0123", index: 1 })
    const session = await api.getSession({ sessionId: root })
    expect(session.data?.data.usage?.subtree.costUsd).toBe(0.07)
    const approvals = await api.listApprovalRequests()
    expect(approvals.data?.data[0]?.harnessCheck).toEqual({ script: "run-tests", event: "before_finish" })
    expect(approvals.data?.data[1]?.harnessCheckSubAgent).toEqual({ persona: "code-review", event: "file_changed" })
    const questions = await api.listQuestions()
    expect(questions.data?.data[0]?.probe?.index).toBe(1)
  })

  it("replays earlier trigger results across the sub-agent tree, and none by default", async () => {
    const root = "sn_01jcz8k3m5n6p7q8r9s0t00001"
    const workspace = "/home/dev/projects/atlas"
    const quiet = createFakeEngine()
    const none = await connectEngine({ baseUrl: quiet.baseUrl, fetch: quiet.fetch, workspace }).listTriggerResults({
      sessionId: root,
    })
    expect(none.data?.data).toEqual([])
    const engine = createFakeEngine({ cases: { listTriggerResults: "some" } })
    const api = connectEngine({ baseUrl: engine.baseUrl, fetch: engine.fetch, workspace })
    const results = await api.listTriggerResults({ sessionId: root })
    const rows = results.data?.data ?? []
    expect(rows.map((row) => [row.sessionId === root, row.outcome])).toEqual([
      [true, "failed"],
      [false, "passed"],
      [true, "delegated"],
      [false, "failed"],
    ])
    const times = rows.map((row) => Date.parse(row.createdAt))
    expect(times.every(Number.isFinite)).toBe(true)
    expect(times).toEqual([...times].sort((a, b) => a - b))
    expect(rows[0]?.createdAt).toBe("2026-12-18T01:30:00.000Z")
    expect(rows[1]?.rootSessionId).toBe(root)
    expect(rows[0]?.messageId).toBe("mg_01jcz8k3m5n6p7q8r9s0t00011")
    expect(new Set(rows.map((row) => row.resultId)).size).toBe(rows.length)
  })

  it("lists the stored result of a live trigger event under the same result id", async () => {
    const workspace = "/home/dev/projects/atlas"
    const live = createFakeEngine({ cases: { streamWorkspaceEvents: "trigger-ran" } })
    const { stream } = await connectEngine({ baseUrl: live.baseUrl, fetch: live.fetch, workspace }).streamWorkspaceEvents(
      { sseMaxRetryAttempts: 1 },
    )
    const first = await stream.next()
    const frame = first.value
    if (!frame || frame.event !== "harness.trigger.ran") throw new Error("the recorded stream lost its trigger event")
    const listed = createFakeEngine({ cases: { listTriggerResults: "some" } })
    const results = await connectEngine({ baseUrl: listed.baseUrl, fetch: listed.fetch, workspace }).listTriggerResults({
      sessionId: "sn_01jcz8k3m5n6p7q8r9s0t00001",
    })
    const rows = results.data?.data ?? []
    const same = rows.filter((row) => row.resultId === frame.data.resultId)
    expect(same).toHaveLength(1)
    expect(same[0]).toMatchObject(frame.data)
  })

  it("lists an agent that offers the improvement loop", async () => {
    const engine = createFakeEngine()
    const api = connectEngine({ baseUrl: engine.baseUrl, fetch: engine.fetch, workspace: "/home/dev/projects/atlas" })
    const agents = await api.listAgentProfiles()
    expect(agents.data?.data.map((agent) => [agent.name, agent.improvementOffered])).toEqual([
      ["build", true],
      ["explore", false],
    ])
  })

  it("streams a recorded harness trigger result", async () => {
    const engine = createFakeEngine({ cases: { streamWorkspaceEvents: "trigger-ran" } })
    const api = connectEngine({ baseUrl: engine.baseUrl, fetch: engine.fetch, workspace: "/home/dev/projects/atlas" })
    const { stream } = await api.streamWorkspaceEvents({ sseMaxRetryAttempts: 1 })
    const first = await stream.next()
    expect(first.value).toMatchObject({ event: "harness.trigger.ran", data: { outcome: "failed", exitCode: 1 } })
  })

  it("replays a recorded refusal case through the SDK", async () => {
    const engine = createFakeEngine({ cases: { startTurn: "model-not-available" } })
    const api = connectEngine({ baseUrl: engine.baseUrl, fetch: engine.fetch, workspace: "/home/dev/projects/atlas" })
    const result = await api.startTurn({
      sessionId: "sn_01jcz8k3m5n6p7q8r9s0t00001",
      sendMessageRequest: { blocks: [{ type: "text", text: "hi" }] },
    })
    expect(result.response?.status).toBe(409)
    expect(engineRefusalOf(result.error, 409).code).toBe("model_not_available")
    const [request] = engine.received()
    expect(request?.operationId).toBe("startTurn")
    expect(request?.pathParams).toEqual({ sessionId: "sn_01jcz8k3m5n6p7q8r9s0t00001" })
    expect(request?.headers["x-ellmgate-workspace"]).toBe("%2Fhome%2Fdev%2Fprojects%2Fatlas")
    expect(request?.body).toEqual({ blocks: [{ type: "text", text: "hi" }] })
  })

  it("streams recorded event frames as server-sent events", async () => {
    const engine = createFakeEngine()
    const api = connectEngine({ baseUrl: engine.baseUrl, fetch: engine.fetch, workspace: "/home/dev/projects/atlas" })
    const { stream } = await api.streamWorkspaceEvents({ sseMaxRetryAttempts: 1 })
    const first = await stream.next()
    expect(first.value).toEqual({ event: "stream.opened", workspace: null, data: { apiRevision: 1 } })
  })

  it("echoes the caller's request id and repeats it in error bodies", async () => {
    const engine = createFakeEngine()
    const id = uuidV7()
    const refused = await engine.handle(
      new Request(`${FAKE_ENGINE_URL}/api/v1/system/health`, { headers: { [REQUEST_ID_HEADER]: id } }),
    )
    expect(refused.status).toBe(409)
    expect(refused.headers.get(REQUEST_ID_HEADER)).toBe(id)
    expect((await refused.json()).error.requestId).toBe(id)
    const healthy = await engine.handle(
      new Request(`${FAKE_ENGINE_URL}/api/v1/system/health`, {
        headers: { "x-ellmgate-client": "tui/0.1.0; api=1; rev=1", [REQUEST_ID_HEADER]: "not-an-id" },
      }),
    )
    const assigned = healthy.headers.get(REQUEST_ID_HEADER) ?? ""
    expect(isUuidV7(assigned)).toBe(true)
    expect(assigned).not.toBe("not-an-id")
  })

  it("refuses a case that was never recorded", () => {
    expect(() => createFakeEngine({ cases: { listSessions: "no-such-case" } })).toThrow(/listSessions\.no-such-case/)
    expect(() => createFakeEngine({ cases: { noSuchOperation: "basic" } })).toThrow(/noSuchOperation/)
  })

  it("keeps the request log immutable between calls", async () => {
    const engine = createFakeEngine()
    const api = connectEngine({ baseUrl: engine.baseUrl, fetch: engine.fetch })
    await api.getSystemHealth()
    const before = engine.received()
    await api.getSystemVersion()
    expect(before).toHaveLength(1)
    expect(engine.received()).toHaveLength(2)
  })
})
