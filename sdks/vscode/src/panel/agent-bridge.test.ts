import { afterEach, describe, expect, it } from "bun:test"
import { AgentBridge, composePromptText, mainAgentsFrom, parseEventData, parseSlashInvocation } from "./agent-bridge"
import type { AgentConnection } from "./agent-server"
import { EngineRefusalError } from "./engine-v1"
import catalog from "../../../../packages/sdk/contract/v1/route-catalog.json"
import { operationOf, recordedExchange, replay } from "./engine-exchanges.test-support"

interface RecordedRequest {
  method: string
  path: string
  operationId: string | undefined
  query: Record<string, string>
  headers: Record<string, string>
  body: unknown
}

type Handler = (operationId: string | undefined, url: URL) => Response | Promise<Response>

const recorded: RecordedRequest[] = []

afterEach(() => recorded.splice(0))

const SESSION_ID = "sn_01jcz8k3m5n6p7q8r9s0t00001"
const WORKSPACE = "/work/my repo"

function bridge(handler: Handler, sink: Partial<ConstructorParameters<typeof AgentBridge>[1]> = {}): AgentBridge {
  const connection: AgentConnection = { baseUrl: "http://engine.test", authHeader: "Basic abc", directory: WORKSPACE }
  const request = ((url: string, init?: { method?: string; body?: unknown; headers?: Record<string, string> }) => {
    const parsed = new URL(url)
    const method = init?.method ?? "GET"
    const operationId = operationOf(method, parsed.pathname)
    const raw = typeof init?.body === "string" ? init.body : ""
    recorded.push({
      method,
      path: parsed.pathname,
      operationId,
      query: Object.fromEntries(parsed.searchParams.entries()),
      headers: init?.headers ?? {},
      body: raw ? JSON.parse(raw) : undefined,
    })
    return Promise.resolve(handler(operationId, parsed)) as unknown as ReturnType<typeof fetch>
  }) as ConstructorParameters<typeof AgentBridge>[2]
  return new AgentBridge(connection, { onEvent: () => undefined, onStreamError: () => undefined, ...sink }, request)
}

function routed(responses: Record<string, () => Response>): Handler {
  return (operationId) => {
    const answer = operationId ? new Map(Object.entries(responses)).get(operationId) : undefined
    return answer ? answer() : new Response("unexpected", { status: 500 })
  }
}

const created = () => replay(recordedExchange("createSession", "titled"))
const accepted = () => replay(recordedExchange("startTurn", "accepted"))

function operations(): Array<string | undefined> {
  return recorded.map((request) => request.operationId)
}

describe("engine API v1 requests", () => {
  it("sends the client handshake and the encoded workspace on every request, and no directory query", async () => {
    const client = bridge(routed({ listSessions: () => replay(recordedExchange("listSessions", "first-page")) }))
    await client.listSessions()
    const [request] = recorded
    expect(request.operationId).toBe("listSessions")
    expect(request.headers["x-ellmgate-client"]).toMatch(/^vscode\/[A-Za-z0-9.+-]+; api=1; rev=1$/)
    expect(request.headers["x-ellmgate-workspace"]).toBe(encodeURIComponent(WORKSPACE))
    expect(request.headers.Authorization).toBe("Basic abc")
    expect(request.query).toEqual({ rootsOnly: "true" })
  })

  it("lists root sessions from the recorded page", async () => {
    const client = bridge(routed({ listSessions: () => replay(recordedExchange("listSessions", "first-page")) }))
    const sessions = await client.listSessions()
    expect(sessions[0]).toEqual({
      id: SESSION_ID,
      title: "Fix the login redirect",
      updated: "2024-11-14T02:07:40.000Z",
    })
  })

  it("lists only primary agents, with the improvement offer the engine recorded", async () => {
    const client = bridge(routed({ listAgentProfiles: () => replay(recordedExchange("listAgentProfiles", "build")) }))
    expect(await client.listAgents()).toEqual([{ name: "build", description: undefined, improvementOffered: true }])
  })

  it("uses the model catalogue to expose each agent's supported attachment types", async () => {
    const input = { text: true, image: false, audio: false, video: false, pdf: false }
    const model = (id: string, image: boolean) => ({
      id, providerId: "test", api: { id, url: "", package: "" }, name: id,
      capabilities: {
        temperature: false, reasoning: false, toolCalls: true, attachments: image,
        input: { ...input, image }, output: input, interleavedReasoning: false,
      },
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      limits: { contextTokens: 10, outputTokens: 10 },
      status: "active", headers: {}, releaseDate: "", variants: [],
    })
    const ref = (modelId: string) => ({ providerId: "test", modelId })
    const profile = { mode: "primary", toolRules: [] }
    const client = bridge(routed({
      listAgentProfiles: () => Response.json({ data: [
        { ...profile, name: "default", isDefault: true },
        { ...profile, name: "vision", model: ref("image") },
        { ...profile, name: "mixed", model: ref("image"), modelStrategy: "routed",
          routingRules: [{ conditions: [], model: ref("text") }] },
      ] }),
      listProviders: () => Response.json({ data: [{
        id: "test", name: "Test", source: "configuration", envVars: [],
        defaultModelId: "text", models: [model("text", false), model("image", true)],
      }] }),
      getEffectiveSettings: () => Response.json({ data: { defaultModel: null } }),
    }))
    const agents = await client.listComposerAgents()
    expect(agents.map(({ name, fileInput }) => [name, fileInput])).toEqual([
      ["default", { image: false, pdf: false }],
      ["vision", { image: true, pdf: false }],
      ["mixed", { image: false, pdf: false }],
    ])
  })

  it("loads every message of a session through the v1 message list", async () => {
    const exchange = recordedExchange("listMessages", "turn")
    const client = bridge(routed({ listMessages: () => replay(exchange) }))
    const { messages } = await client.loadSession(SESSION_ID)
    expect(operations()).toEqual(["listMessages"])
    expect(messages).toEqual((exchange.response.body as { data: unknown[] }).data)
  })

  it("walks back from the newest page and returns the transcript oldest first", async () => {
    const exchange = recordedExchange("listMessages", "turn")
    const [template] = (exchange.response.body as { data: Array<Record<string, unknown>> }).data
    const message = (order: number) => ({ ...template, id: `mg_01jcz8k3m5n6p7q8r9s0t0000${order}`, order })
    const pages = new Map<string, { data: unknown[]; nextCursor: string | null }>([
      ["", { data: [message(3), message(4)], nextCursor: "older" }],
      ["older", { data: [message(1), message(2)], nextCursor: null }],
    ])
    const client = bridge((operationId, url) =>
      operationId === "listMessages"
        ? Response.json(pages.get(url.searchParams.get("cursor") ?? ""))
        : new Response("unexpected", { status: 500 }),
    )
    const { messages } = await client.loadSession(SESSION_ID)
    expect(recorded.map((request) => request.query.cursor ?? "")).toEqual(["", "older"])
    expect(messages.map((entry) => entry.order)).toEqual([1, 2, 3, 4])
  })

  it("sends /compact to the verified session using its last reply model, followed by an ordinary turn", async () => {
    const client = bridge(routed({
      listMessages: () => replay(recordedExchange("listMessages", "turn")),
      compactSession: () => replay(recordedExchange("compactSession", "manual")),
      startTurn: accepted,
    }))
    await client.loadSession(SESSION_ID)
    await client.submitPrompt("/compact", [], "different-persona")
    await client.submitPrompt("continue", [])
    expect(operations()).toEqual(["listMessages", "listMessages", "compactSession", "startTurn"])
    expect(recorded[2].body).toEqual({ providerId: "anthropic", modelId: "claude-sonnet", automatic: false })
    expect(recorded[2].headers["Idempotency-Key"]).toBeTruthy()
    expect(recorded[3].body).toEqual({ blocks: [{ type: "text", text: "continue" }] })
  })

  it("does not submit a turn for /compact without a verified session, reply model, or after a session switch", async () => {
    let switchSession = false
    const client = bridge(routed({listMessages: () => {
      if (switchSession) client.newSession()
      return Response.json({data: [], nextCursor: null})
    }}))
    await expect(client.submitPrompt("/compact", [])).rejects.toThrow()
    expect(operations()).toEqual([])
    await client.loadSession(SESSION_ID)
    await expect(client.submitPrompt("/compact", [])).rejects.toThrow()
    await expect(client.submitPrompt("/compact", [{ path: "sample.md" }])).rejects.toThrow()
    switchSession = true
    await expect(client.submitPrompt("/compact", [])).rejects.toThrow()
    expect(operations()).toEqual(["listMessages", "listMessages", "listMessages"])
  })

  it("preserves the Engine policy refusal when manual compaction is denied", async () => {
    const client = bridge(routed({
      listMessages: () => replay(recordedExchange("listMessages", "turn")),
      compactSession: () => replay(recordedExchange("startTurn", "policy-hold")),
    }))
    await client.loadSession(SESSION_ID)
    const error = await client.submitPrompt("/compact", []).catch((value: unknown) => value)
    expect(error).toBeInstanceOf(EngineRefusalError)
    expect((error as EngineRefusalError).code).toBe("policy_hold")
    expect(operations()).toEqual(["listMessages", "listMessages", "compactSession"])
  })

  it("starts a turn with text blocks and the chosen agent", async () => {
    const client = bridge(
      routed({
        listSlashCommands: () => replay(recordedExchange("listSlashCommands", "one")),
        createSession: created,
        startTurn: accepted,
      }),
    )
    await client.submitPrompt("Fix the login redirect", [{ path: "src/a.ts", startLine: 3 }], "build")
    expect(operations()).toEqual(["createSession", "startTurn"])
    expect(recorded[1].body).toEqual({
      blocks: [{ type: "text", text: "Fix the login redirect\n\n@src/a.ts#L3" }],
      agent: "build",
    })
  })

  it("sends attachments as engine attachment blocks after the prompt text", async () => {
    const client = bridge(routed({ createSession: created, startTurn: accepted }))
    const attachment = {
      fileName: "shot.png",
      mediaType: "image/png",
      dataUrl: "data:image/png;base64,iVBORw0KGgo=",
      size: 8,
    }
    await client.submitPrompt("Describe it", [], undefined, [attachment])
    expect(recorded[1].body).toEqual({
      blocks: [
        { type: "text", text: "Describe it" },
        { type: "attachment", mediaType: "image/png", fileName: "shot.png", url: attachment.dataUrl },
      ],
    })
  })

  it("refuses attachments over the gateway's limits before anything is sent", async () => {
    const client = bridge(routed({ createSession: created, startTurn: accepted }))
    const large = {
      fileName: "large.png",
      mediaType: "image/png",
      dataUrl: "data:image/png;base64,iVBORw0KGgo=",
      size: 10 * 1024 * 1024,
    }
    await expect(client.submitPrompt("Describe them", [], undefined, [large, large, large, large])).rejects.toThrow(
      /larger, or more numerous, than the gateway accepts/,
    )
    expect(operations()).toEqual([])
  })

  it("starts an improvement with the same blocks as a turn and a fresh idempotency key", async () => {
    const client = bridge(routed({
      createSession: created,
      startImprovement: () => replay(recordedExchange("startImprovement", "accepted")),
    }))
    await client.startImprovement("Fix it", [{ path: "src/a.ts" }], "build")
    expect(operations()).toEqual(["createSession", "startImprovement"])
    expect(recorded[1].body).toEqual({ blocks: [{ type: "text", text: "Fix it\n\n@src/a.ts" }], agent: "build" })
    expect(recorded[1].headers["Idempotency-Key"] ?? recorded[1].headers["idempotency-key"]).toBeString()
  })

  it("keeps the improvement_unavailable code when the persona does not offer the loop", async () => {
    const client = bridge(routed({
      createSession: created,
      startImprovement: () => replay(recordedExchange("startImprovement", "unavailable")),
    }))
    const failure = await client.startImprovement("Fix it", []).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(EngineRefusalError)
    expect((failure as EngineRefusalError).code).toBe("improvement_unavailable")
    expect((failure as EngineRefusalError).status).toBe(409)
  })

  it("tells the host which session became active", async () => {
    const active: string[] = []
    const client = bridge(routed({ createSession: created, startTurn: accepted }), {
      onActiveSession: (id) => active.push(id),
    })
    await client.submitPrompt("hello", [])
    expect(active).toEqual([SESSION_ID])
  })

  it("runs a plugin slash command through runSlashCommand", async () => {
    const plugin = { data: [{ name: "review", source: "plugin", template: "", hints: [] }] }
    const client = bridge(
      routed({
        listSlashCommands: () => Response.json(plugin),
        createSession: created,
        runSlashCommand: () => replay(recordedExchange("runSlashCommand", "review")),
      }),
    )
    await client.submitPrompt("/review src/auth.ts", [])
    expect(operations()).toEqual(["listSlashCommands", "createSession", "runSlashCommand"])
    expect(recorded[2].body).toEqual(recordedExchange("runSlashCommand", "review").request.body)
  })

  it("runs a managed console command through runSlashCommand like the TUI and Desktop", async () => {
    const client = bridge(
      routed({
        listSlashCommands: () => replay(recordedExchange("listSlashCommands", "one")),
        createSession: created,
        runSlashCommand: () => replay(recordedExchange("runSlashCommand", "review")),
      }),
    )
    await client.submitPrompt("/Review src/auth.ts", [])
    expect(operations()).toEqual(["listSlashCommands", "createSession", "runSlashCommand"])
    expect(recorded[2].body).toEqual({ commandName: "review", arguments: "src/auth.ts" })
  })

  it("keeps a slash name the engine does not list on startTurn", async () => {
    const client = bridge(
      routed({
        listSlashCommands: () => replay(recordedExchange("listSlashCommands", "one")),
        createSession: created,
        startTurn: accepted,
      }),
    )
    await client.submitPrompt("/unknown src/auth.ts", [])
    expect(operations()).toEqual(["listSlashCommands", "createSession", "startTurn"])
  })

  it("shows the reconnect text when the offline configuration has expired", async () => {
    const exchange = recordedExchange("startTurn", "config-offline-expired")
    const client = bridge(routed({ createSession: created, startTurn: () => replay(exchange) }))
    await expect(client.submitPrompt("hello", [])).rejects.toThrow(/Reconnect to your organisation/)
  })

  it("explains a device key refusal from the v1 envelope", async () => {
    const refusal = {
      error: {
        code: "device_key_unavailable",
        message: "The device key is unavailable",
        status: 503,
        details: { reason: "helper_not_found" },
      },
    }
    const client = bridge(routed({ createSession: created, startTurn: () => Response.json(refusal, { status: 503 }) }))
    await expect(client.submitPrompt("hello", [])).rejects.toThrow(/keychain helper is missing/)
  })

  it("shows the engine's own text for other refusals", async () => {
    const exchange = recordedExchange("startTurn", "config-pending")
    const client = bridge(routed({ createSession: created, startTurn: () => replay(exchange) }))
    const expected = (exchange.response.body as { error: { message: string } }).error.message
    await expect(client.submitPrompt("hello", [])).rejects.toThrow(expected)
  })

  it("runs a shell command with the agent the recorded exchange names", async () => {
    const client = bridge(
      routed({ createSession: created, runShellCommand: () => replay(recordedExchange("runShellCommand", "status")) }),
    )
    await client.submitShell("git status", "build")
    expect(recorded[1].body).toEqual(recordedExchange("runShellCommand", "status").request.body)
  })

  it("falls back to the default agent for a shell command", async () => {
    const client = bridge(
      routed({
        createSession: created,
        listAgentProfiles: () => replay(recordedExchange("listAgentProfiles", "build")),
        runShellCommand: () => replay(recordedExchange("runShellCommand", "status")),
      }),
    )
    await client.submitShell("git status")
    expect(operations()).toEqual(["createSession", "listAgentProfiles", "runShellCommand"])
    expect(recorded[2].body).toEqual({ agent: "build", command: "git status" })
  })

  it("sends a fresh Idempotency-Key on every command the catalogue marks idempotent", async () => {
    const plugin = { data: [{ name: "review", source: "plugin", template: "", hints: [] }] }
    const client = bridge(
      routed({
        listSlashCommands: () => Response.json(plugin),
        createSession: created,
        startTurn: accepted,
        runSlashCommand: () => replay(recordedExchange("runSlashCommand", "review")),
        runShellCommand: () => replay(recordedExchange("runShellCommand", "status")),
      }),
    )
    await client.submitPrompt("/review src/auth.ts", [])
    await client.submitShell("git status", "build")
    client.newSession()
    await client.submitPrompt("/other", [])
    const idempotent = new Set(
      (catalog as { routes: Array<{ operationId: string; idempotencyKey: boolean }> }).routes
        .filter((route) => route.idempotencyKey)
        .map((route) => route.operationId),
    )
    const sent = recorded.filter((request) => idempotent.has(request.operationId ?? ""))
    expect(sent.map((request) => request.operationId)).toEqual([
      "createSession",
      "runSlashCommand",
      "runShellCommand",
      "createSession",
      "startTurn",
    ])
    const keys = sent.map((request) => request.headers["Idempotency-Key"] ?? "")
    expect(keys.every((key) => /^[A-Za-z0-9_-]{16,128}$/.test(key))).toBe(true)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it("cancels the running turn", async () => {
    const client = bridge(
      routed({
        listMessages: () => replay(recordedExchange("listMessages", "turn")),
        cancelTurn: () => replay(recordedExchange("cancelTurn", "basic")),
      }),
    )
    await client.loadSession(SESSION_ID)
    await client.abort()
    expect(operations()).toEqual(["listMessages", "cancelTurn"])
  })

  it("decides an approval with the v1 decision values", async () => {
    const client = bridge(routed({ decideApproval: () => replay(recordedExchange("decideApproval", "allow-once")) }))
    await client.replyPermission("ap_01jcz8k3m5n6p7q8r9s0t00001", "allow_once")
    expect(recorded[0].operationId).toBe("decideApproval")
    expect(recorded[0].body).toEqual(recordedExchange("decideApproval", "allow-once").request.body)
  })

  it("surfaces a refused session approval with its code", async () => {
    const client = bridge(
      routed({ decideApproval: () => replay(recordedExchange("decideApproval", "always-forbidden")) }),
    )
    const failure = await client
      .replyPermission("ap_01jcz8k3m5n6p7q8r9s0t00001", "allow_always")
      .catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(EngineRefusalError)
    expect((failure as EngineRefusalError).code).toBe("allow_always_not_permitted")
  })

  it("opens a recorded edit using the engine-approved session, message, block and file index", async () => {
    const exchange = recordedExchange("getMessage", "reply")
    const body = exchange.response.body as { data: { id: string; blocks?: unknown[] } }
    const slash = "/work/src/edit.ts"
    const patch = "--- old\n+++ new\n@@ -30,1 +30,1 @@\n-old\n+new\n"
    const blockId = "bk_01jcz8k3m5n6p7q8r9s0t00001"
    const ref = { sessionId: SESSION_ID, messageId: body.data.id, blockId, fileIndex: 0 }
    const client = bridge(routed({
      listMessages: () => replay(recordedExchange("listMessages", "turn")),
      getMessage: () => Response.json({ data: { ...body.data, blocks: [{
        id: blockId, sessionId: SESSION_ID, messageId: body.data.id, order: 0, type: "tool_call", callId: "edit-1",
        toolName: "edit", executor: "engine", progress: {
          status: "succeeded", title: "src/edit.ts", output: "Done", input: {},
          startedAt: "2024-11-14T02:06:40.050Z", endedAt: "2024-11-14T02:06:41.005Z",
          metadata: { kind: "edit", filePath: slash, diff: patch, diffStats: { additions: 1, deletions: 1 } },
        },
      }] } }),
    }))
    expect(await client.modelChange(ref)).toBeUndefined()
    expect(recorded).toHaveLength(0)
    await client.loadSession(SESSION_ID)
    expect(await client.modelChange(ref)).toEqual({
      summary: { ...ref, path: slash, label: "src/edit.ts", change: "update", additions: 1, deletions: 1 },
      contents: { patch },
    })
    expect(recorded[1].headers["x-ellmgate-workspace"]).toBe(encodeURIComponent(WORKSPACE))
    expect(await client.modelChange({ ...ref, fileIndex: 1 })).toBeUndefined()
    expect(await client.modelChange({ ...ref, blockId: "bk_01jcz8k3m5n6p7q8r9s0t00009" })).toBeUndefined()
    client.newSession()
    expect(await client.modelChange(ref)).toBeUndefined()
    expect(recorded.filter((request) => request.operationId === "getMessage")).toHaveLength(3)
  })

  it("discards a change response if the session changed and was reopened during the request", async () => {
    const exchange = recordedExchange("getMessage", "reply")
    const body = exchange.response.body as { data: { id: string } }
    const blockId = "bk_01jcz8k3m5n6p7q8r9s0t00001"
    const response = Promise.withResolvers<Response>()
    const client = bridge((operation) => operation === "getMessage"
      ? response.promise
      : replay(recordedExchange("listMessages", "turn")),
    )
    await client.loadSession(SESSION_ID)
    const ref = { sessionId: SESSION_ID, messageId: body.data.id, blockId, fileIndex: 0 }
    const awaitingChange = client.modelChange(ref)
    await client.loadSession("sn_01jcz8k3m5n6p7q8r9s0t00009")
    await client.loadSession(SESSION_ID)
    response.resolve(Response.json({ data: { ...body.data, blocks: [{
      id: blockId, sessionId: SESSION_ID, messageId: body.data.id, order: 0, type: "tool_call", callId: "edit-1",
      toolName: "edit", executor: "engine", progress: {
        status: "succeeded", title: "src/edit.ts", output: "Done", input: {},
        startedAt: "2024-11-14T02:06:40.050Z", endedAt: "2024-11-14T02:06:41.005Z",
        metadata: { kind: "edit", filePath: "/work/src/edit.ts", diff: "+new", diffStats: { additions: 1, deletions: 0 } },
      },
    }] } }))
    expect(await awaitingChange).toBeUndefined()
  })

  it("reads session changes for a message", async () => {
    const client = bridge(
      routed({
        listMessages: () => replay(recordedExchange("listMessages", "turn")),
        listSessionChanges: () => replay(recordedExchange("listSessionChanges", "one")),
      }),
    )
    await client.loadSession(SESSION_ID)
    const diffs = await client.fetchDiff("mg_01jcz8k3m5n6p7q8r9s0t00002")
    expect(recorded[1].query).toEqual({ messageId: "mg_01jcz8k3m5n6p7q8r9s0t00002" })
    expect(diffs).toEqual([
      {
        path: "src/app.ts",
        before: "export const a = 1\n",
        after: "export const a = 2\n",
        additions: 1,
        deletions: 1,
        status: "modified",
      },
    ])
  })
})

describe("AgentBridge questions", () => {
  it("hydrates model plans and only the verified chat's pending questions", async () => {
    const another = "sn_01jcz8k3m5n6p7q8r9s0t00002"
    const question = (sessionId: string, suffix: string) => ({
      id: "qn_01jcz8k3m5n6p7q8r9s0t0000" + suffix,
      sessionId,
      items: [{ text: "What do you prefer?", heading: "", choices: [] }],
    })
    const plan = [{ id: "plan_1", content: "Run tests", priority: "high", status: "in_progress" }]
    const client = bridge(routed({
      listMessages: () => Response.json({ data: [], nextCursor: null }),
      listQuestions: () => Response.json({ data: [question(SESSION_ID, "1"), question(another, "2")] }),
      getSessionPlan: () => Response.json({ data: plan }),
    }))
    expect(await client.pendingQuestions(another)).toBeUndefined()
    expect(operations()).toEqual([])
    await client.loadSession(SESSION_ID)
    expect(await client.pendingQuestions(SESSION_ID)).toEqual([question(SESSION_ID, "1")])
    expect(await client.sessionPlan(SESSION_ID)).toEqual(plan)
    client.newSession()
    expect(await client.sessionPlan(SESSION_ID)).toBeUndefined()
    expect(operations()).toEqual(["listMessages", "listQuestions", "getSessionPlan"])
  })

  it("includes the questions the open chat's sub-agents asked", async () => {
    const question = (sessionId: string, suffix: string) => ({
      id: "qn_01jcz8k3m5n6p7q8r9s0t0000" + suffix,
      sessionId,
      items: [{ text: "Which folder?", heading: "", choices: [] }],
    })
    const child = { ...question("sn_01jcz8k3m5n6p7q8r9s0t00009", "3"), rootSessionId: SESSION_ID, agent: "explore" }
    const client = bridge(routed({
      listMessages: () => Response.json({ data: [], nextCursor: null }),
      listQuestions: () => Response.json({ data: [question(SESSION_ID, "1"), child] }),
    }))
    await client.loadSession(SESSION_ID)
    expect(await client.pendingQuestions(SESSION_ID)).toEqual([question(SESSION_ID, "1"), child])
  })

  it("discards pending questions if the active chat changes during hydration", async () => {
    let complete = (response: Response) => { void response }
    const wait = new Promise<Response>((resolve) => { complete = resolve })
    const client = bridge(routed({
      listMessages: () => Response.json({ data: [], nextCursor: null }),
      listQuestions: () => wait,
    }))
    await client.loadSession(SESSION_ID)
    const request = client.pendingQuestions(SESSION_ID)
    await client.loadSession("sn_01jcz8k3m5n6p7q8r9s0t00002")
    complete(Response.json({ data: [] }))
    expect(await request).toBeUndefined()
  })
  it("answers with one list of labels per question", async () => {
    const client = bridge(routed({ answerQuestion: () => replay(recordedExchange("answerQuestion", "basic")) }))
    await client.replyQuestion("qn_01jcz8k3m5n6p7q8r9s0t00001", [["SQLite"]])
    expect(recorded[0].operationId).toBe("answerQuestion")
    expect(recorded[0].body).toEqual(recordedExchange("answerQuestion", "basic").request.body)
  })

  it("dismisses a question", async () => {
    const client = bridge(routed({ dismissQuestion: () => replay(recordedExchange("dismissQuestion", "basic")) }))
    await client.rejectQuestion("qn_01jcz8k3m5n6p7q8r9s0t00001")
    expect(recorded[0].operationId).toBe("dismissQuestion")
  })

  it("fails loudly when the engine refuses the answer", async () => {
    const client = bridge(() => new Response("nope", { status: 500 }))
    await expect(client.replyQuestion("qn_1", [["Yes"]])).rejects.toThrow("500")
  })
})

describe("AgentBridge session expiry", () => {
  it("tells the host when the engine answers 401 session_expired in the v1 envelope", async () => {
    const expired: string[] = []
    const client = bridge(() => replay(recordedExchange("getSession", "expired")), {
      onSessionExpired: (code) => expired.push(code),
    })
    const response = await client.engineRequest(`/sessions/${SESSION_ID}`, { method: "GET" })
    expect(response.status).toBe(401)
    expect(expired).toEqual(["session_expired"])
  })
})

describe("parseEventData", () => {
  it("parses a v1 frame with its event name, workspace and data", () => {
    const frame = parseEventData(`{"event":"stream.opened","workspace":null,"data":{"apiRevision":1}}`)
    expect(frame).toEqual({ event: "stream.opened", workspace: null, data: { apiRevision: 1 } })
  })

  it("parses the resync request", () => {
    const frame = parseEventData(`{"event":"stream.resync_required","workspace":null,"data":{}}`)
    expect(frame?.event).toBe("stream.resync_required")
  })

  it("ignores a frame whose data does not match its event", () => {
    expect(parseEventData(`{"event":"session.turn.finished","workspace":"/w","data":{}}`)).toBeUndefined()
    expect(parseEventData(`{"event":"session.unknown","workspace":"/w","data":{}}`)).toBeUndefined()
  })

  it("ignores empty data, invalid JSON and payloads that are not v1 frames", () => {
    expect(parseEventData(``)).toBeUndefined()
    expect(parseEventData(`{not json}`)).toBeUndefined()
    expect(parseEventData(`{"type":"session.idle","properties":{}}`)).toBeUndefined()
  })
})

describe("composePromptText", () => {
  it("returns the text unchanged with no context", () => {
    expect(composePromptText("hello", [])).toBe("hello")
  })

  it("appends a whole-file mention and line ranges", () => {
    expect(composePromptText("look", [{ path: "src/a.ts" }])).toBe("look\n\n@src/a.ts")
    expect(composePromptText("look", [{ path: "src/a.ts", startLine: 3, endLine: 8 }])).toBe("look\n\n@src/a.ts#L3-8")
    expect(composePromptText("look", [{ path: "src/a.ts", startLine: 5, endLine: 5 }])).toBe("look\n\n@src/a.ts#L5")
  })
})

describe("parseSlashInvocation", () => {
  it("separates a slash command from its arguments", () => {
    expect(parseSlashInvocation("/issue_tracker_create fix it")).toEqual({
      name: "issue_tracker_create",
      arguments: "fix it",
    })
  })

  it("does not parse ordinary text or a bare slash", () => {
    expect(parseSlashInvocation("please /issue_tracker_create")).toBeUndefined()
    expect(parseSlashInvocation("/")).toBeUndefined()
  })
})

describe("mainAgentsFrom", () => {
  const page = (items: unknown[]) => ({ data: items })

  it("keeps primary and all-mode agents and puts the console default first", () => {
    const raw = page([
      { name: "build", mode: "primary", description: "General coding", toolRules: [], options: {} },
      { name: "review", mode: "all", isDefault: true, toolRules: [], options: {} },
    ])
    expect(mainAgentsFrom(raw)).toEqual([
      { name: "review", description: undefined, isDefault: true },
      { name: "build", description: "General coding" },
    ])
  })

  it("excludes subagent-only and hidden entries", () => {
    const raw = page([
      { name: "build", mode: "primary", toolRules: [], options: {} },
      { name: "title", mode: "subagent", toolRules: [], options: {} },
      { name: "compaction", mode: "primary", hidden: true, toolRules: [], options: {} },
    ])
    expect(mainAgentsFrom(raw)).toEqual([{ name: "build", description: undefined }])
  })

  it("passes on an agent's colour only when it is a six digit hex colour", () => {
    const raw = page([
      { name: "build", mode: "primary", color: "#22C55E", toolRules: [], options: {} },
      { name: "plan", mode: "primary", color: "#22c55e;background:url(x)", toolRules: [], options: {} },
      { name: "review", mode: "primary", color: "", toolRules: [], options: {} },
    ])
    expect(mainAgentsFrom(raw)).toEqual([
      { name: "build", description: undefined, color: "#22C55E" },
      { name: "plan", description: undefined },
      { name: "review", description: undefined },
    ])
  })

  it("marks only the agents whose persona offers the improvement loop to this person", () => {
    const raw = page([
      { name: "build", mode: "primary", improvementOffered: true, toolRules: [], options: {} },
      { name: "plan", mode: "primary", improvementOffered: false, toolRules: [], options: {} },
      { name: "review", mode: "primary", toolRules: [], options: {} },
    ])
    expect(mainAgentsFrom(raw)).toEqual([
      { name: "build", description: undefined, improvementOffered: true },
      { name: "plan", description: undefined },
      { name: "review", description: undefined },
    ])
  })

  it("returns [] for a page that does not match the engine contract", () => {
    expect(mainAgentsFrom(page([{ mode: "primary" }, null, "x", { name: "" }]))).toEqual([])
    expect(mainAgentsFrom(page([{ name: "build", mode: "primary" }]))).toEqual([])
    expect(mainAgentsFrom(undefined)).toEqual([])
    expect(mainAgentsFrom([{ name: "build", mode: "primary" }])).toEqual([])
  })
})

describe("organisation policy requests", () => {
  const heldSession = () =>
    new Response(
      JSON.stringify({
        data: {
          ...(recordedExchange("getSession", "basic").response.body as { data: Record<string, unknown> }).data,
          policyHold: {
            class: "file_delete",
            heldAt: "2024-11-14T02:07:40.000Z",
            reason: "session_limit",
            acknowledgementRequired: true,
          },
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    )

  it("reads the session's hold and acknowledges it", async () => {
    const client = bridge(
      routed({
        getSession: heldSession,
        acknowledgePolicyHold: () => replay(recordedExchange("acknowledgePolicyHold", "basic")),
      }),
    )
    expect((await client.policyHold(SESSION_ID))?.reason).toBe("session_limit")
    await client.acknowledgePolicyHold(SESSION_ID)
    expect(operations()).toEqual(["getSession", "acknowledgePolicyHold"])
  })

  it("lists and stops background processes, treating an already ended process as stopped", async () => {
    const client = bridge(
      routed({
        listBackgroundProcesses: () => replay(recordedExchange("listBackgroundProcesses", "one")),
        stopBackgroundProcess: () => replay(recordedExchange("stopBackgroundProcess", "not-found")),
      }),
    )
    const processes = await client.listBackgroundProcesses(SESSION_ID)
    expect(processes.map((process) => process.id)).toEqual(["bp_3f9a1c2d4e5b6a70"])
    await client.stopBackgroundProcess(SESSION_ID, "bp_3f9a1c2d4e5b6a70")
    expect(operations()).toEqual(["listBackgroundProcesses", "stopBackgroundProcess"])
  })

  it("reads the engine's execution status from the effective settings, without the workspace header", async () => {
    const client = bridge(
      routed({ getEffectiveSettings: () => replay(recordedExchange("getEffectiveSettings", "managed")) }),
    )
    expect(await client.executionStatus()).toEqual({
      elevated: true,
      kinds: ["administrators", "full_token", "high_integrity"],
      effective: "refuse",
    })
    expect(operations()).toEqual(["getEffectiveSettings"])
    expect(recorded[0]?.headers["x-ellmgate-workspace"]).toBeUndefined()
  })

  it("has no execution status when the engine refuses or answers outside the contract", async () => {
    const refused = bridge(routed({ getEffectiveSettings: () => new Response("no", { status: 503 }) }))
    expect(await refused.executionStatus()).toBeNull()
    const malformed = bridge(
      routed({
        getEffectiveSettings: () =>
          new Response(JSON.stringify({ data: { execution: { elevated: "yes" } } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      }),
    )
    expect(await malformed.executionStatus()).toBeNull()
  })

  it("keeps the code of a policy_hold refusal so the panel can show the hold", async () => {
    const client = bridge(
      routed({
        createSession: created,
        startTurn: () => replay(recordedExchange("startTurn", "policy-hold")),
      }),
    )
    const failure = await client.submitPrompt("carry on", []).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(EngineRefusalError)
    expect((failure as EngineRefusalError).code).toBe("policy_hold")
  })
})
