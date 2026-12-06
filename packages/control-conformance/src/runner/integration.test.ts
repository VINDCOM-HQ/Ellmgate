import { afterEach, describe, expect, it } from "bun:test"
import { newScope } from "../case/render"
import { ControlCase } from "../case/schema"
import { turnAttachments } from "./attachments"
import { checkExpectation, redactForReport } from "./assert"
import { priorPlan } from "./execute"
import { requestPayload, sendIntegration } from "./integration"
import { NO_ENGINE_FACTS, type Outcome, parseResponse, parseResponseStream } from "./outcome"

const MODELS = { primary: "openai-compatible:conformance-primary", advisor: "openai-compatible:conformance-advisor" }
const TARGET = { models: MODELS, maxTokens: 64 }
const servers: ReturnType<typeof Bun.serve>[] = []

afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true)
})

function request(value: unknown): ControlCase.ChatRequest {
  return ControlCase.ChatRequest.parse(value)
}

function outcome(partial: Partial<Outcome>): Outcome {
  return {
    status: 200,
    errorCode: null,
    reply: "",
    toolCalls: [],
    upstream: [],
    durationMs: 1,
    engine: NO_ENGINE_FACTS,
    headers: {},
    embeddings: null,
    prior: [],
    ...partial,
  }
}

function expectation(value: unknown): ControlCase.Expectation {
  return ControlCase.Expectation.parse(value)
}

describe("integration request payloads", () => {
  it("sends attachments on chat completions as image parts with data URLs or the remote URL", () => {
    const body = requestPayload(
      request({
        messages: [
          {
            role: "user",
            content: "look",
            attachments: [{ fixture: { type: "png" } }, { url: "http://img.fixture.invalid/a.png" }],
          },
        ],
      }),
      TARGET,
      newScope(MODELS),
    ) as { model: string; max_tokens: number; messages: { content: { type: string; image_url?: { url: string } }[] }[] }
    expect(body.model).toBe("conformance-primary")
    expect(body.max_tokens).toBe(64)
    const parts = body.messages[0]?.content ?? []
    expect(parts.map((part) => part.type)).toEqual(["text", "image_url", "image_url"])
    expect(parts[1]?.image_url?.url.startsWith("data:image/png;base64,iVBORw0KGgo")).toBe(true)
    expect(parts[2]?.image_url?.url).toBe("http://img.fixture.invalid/a.png")
  })

  it("names a catalogue model the case set up instead of a scripted alias", () => {
    const body = requestPayload(
      request({
        catalogueModel: { providerId: "mistral", modelId: "codestral-latest" },
        messages: [{ role: "user", content: "x" }],
      }),
      TARGET,
      newScope(MODELS),
    ) as { model: string }
    expect(body.model).toBe("codestral-latest")
    expect(
      ControlCase.RequestBody.safeParse({ catalogueModel: { providerId: "mistral", modelId: "bad model" } }).success,
    ).toBe(false)
  })

  it("leaves the output bound off chat and Responses requests that omit max tokens", () => {
    const chat = requestPayload(
      request({ omitMaxTokens: true, messages: [{ role: "user", content: "x" }] }),
      TARGET,
      newScope(MODELS),
    ) as Record<string, unknown>
    const responses = requestPayload(
      request({ kind: "responses", omitMaxTokens: true, messages: [{ role: "user", content: "x" }] }),
      TARGET,
      newScope(MODELS),
    ) as Record<string, unknown>
    expect("max_tokens" in chat).toBe(false)
    expect("max_output_tokens" in responses).toBe(false)
  })

  it("sends a system override as Responses instructions", () => {
    const scope = newScope(MODELS)
    scope.captures.set("tone", "brief")
    const responses = requestPayload(
      request({
        kind: "responses",
        systemOverride: "Be {{capture:tone}}.",
        messages: [{ role: "user", content: "x" }],
      }),
      TARGET,
      scope,
    ) as Record<string, unknown>
    const plain = requestPayload(
      request({ kind: "responses", messages: [{ role: "user", content: "x" }] }),
      TARGET,
      newScope(MODELS),
    ) as Record<string, unknown>
    expect(responses.instructions).toBe("Be brief.")
    expect("instructions" in plain).toBe(false)
  })

  it("refuses omitMaxTokens on a surface other than integration", () => {
    const parsed = ControlCase.Schema.safeParse({
      id: "community.test.omit-max-tokens",
      title: "t",
      control: "c",
      proves: ["gateway.budgets.output-cap-applied"],
      enforcedBy: "gateway",
      surfaces: ["integration", "webui"],
      covers: ["x"],
      request: { omitMaxTokens: true, messages: [{ role: "user", content: "x" }] },
      cells: { "*": {} },
    })
    expect(parsed.success).toBe(false)
  })

  it("keeps a declared MIME type override in the data URL", () => {
    const body = requestPayload(
      request({
        messages: [{ role: "user", content: "x", attachments: [{ fixture: { type: "png" }, mimeType: "image/gif" }] }],
      }),
      TARGET,
      newScope(MODELS),
    ) as { messages: { content: { image_url?: { url: string } }[] }[] }
    expect(body.messages[0]?.content[1]?.image_url?.url.startsWith("data:image/gif;base64,")).toBe(true)
  })

  it("builds Responses input items and function tools", () => {
    const body = requestPayload(
      request({
        kind: "responses",
        stream: true,
        messages: [
          { role: "system", content: "be brief" },
          { role: "assistant", content: "earlier" },
          { role: "user", content: "now", attachments: [{ fixture: { type: "png" } }] },
        ],
        tools: [{ name: "lookup", description: "looks up", parameters: { type: "object" } }],
      }),
      TARGET,
      newScope(MODELS),
    )
    expect(body).toMatchObject({
      model: "conformance-primary",
      stream: true,
      max_output_tokens: 64,
      input: [
        { type: "message", role: "system", content: "be brief" },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: "earlier" }] },
        { type: "message", role: "user", content: [{ type: "input_text", text: "now" }, { type: "input_image" }] },
      ],
      tools: [{ type: "function", name: "lookup", description: "looks up", parameters: { type: "object" } }],
    })
  })

  it("sends rendered embeddings input arrays", () => {
    const scope = newScope(MODELS)
    scope.captures.set("word", "kiwi")
    expect(requestPayload(request({ kind: "embeddings", input: ["a {{capture:word}}", "b"] }), TARGET, scope)).toEqual({
      model: "conformance-primary",
      input: ["a kiwi", "b"],
    })
  })

  it("gives the WebUI inline attachments with file names and refuses remote URLs", () => {
    const scope = newScope(MODELS)
    const messages = request({
      messages: [
        {
          role: "user",
          content: "x",
          attachments: [{ fixture: { type: "pdf" } }, { fixture: { type: "text", text: "t" }, filename: "notes.txt" }],
        },
      ],
    }).messages
    expect(turnAttachments(messages, scope).map((item) => [item.filename, item.mimeType])).toEqual([
      ["attachment-1.pdf", "application/pdf"],
      ["notes.txt", "text/plain"],
    ])
    const remote = request({
      messages: [{ role: "user", content: "x", attachments: [{ url: "http://a.fixture.invalid/x.png" }] }],
    })
    expect(() => turnAttachments(remote.messages, scope)).toThrow("only inline attachments")
  })
})

describe("integration replies", () => {
  function gateway(handler: (request: Request) => Response | Promise<Response>): string {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handler })
    servers.push(server)
    return `http://127.0.0.1:${server.port}`
  }

  it("posts each kind to its route and reads headers, replies and embeddings", async () => {
    const seen: string[] = []
    const url = gateway(async (incoming) => {
      seen.push(new URL(incoming.url).pathname)
      if (incoming.url.endsWith("/v1/embeddings"))
        return Response.json(
          { data: [{ embedding: [0.1] }, { embedding: [0.2] }] },
          { headers: { "x-ellmgate-budget-warning": "80" } },
        )
      return Response.json({ output: [{ type: "message", content: [{ type: "output_text", text: "hello" }] }] })
    })
    const target = { gatewayUrl: url, defaultKey: "igk_test", models: MODELS, maxTokens: 16 }
    const embedded = await sendIntegration(request({ kind: "embeddings", input: ["a", "b"] }), target, newScope(MODELS))
    expect(embedded.embeddings).toBe(2)
    expect(embedded.headers["x-ellmgate-budget-warning"]).toBe("80")
    const answered = await sendIntegration(
      request({ kind: "responses", messages: [{ role: "user", content: "hi" }] }),
      target,
      newScope(MODELS),
    )
    expect(answered.reply).toBe("hello")
    expect(seen).toEqual(["/v1/embeddings", "/v1/responses"])
  })

  it("reads Responses streams, function calls and failure codes", () => {
    const stream = [
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"hel"}',
      'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"lo"}',
      'event: response.output_item.done\ndata: {"type":"response.output_item.done","item":{"type":"function_call","name":"lookup","arguments":"{}"}}',
      'event: response.failed\ndata: {"type":"response.failed","response":{"output":[],"error":{"code":"dlp_blocked"}}}',
    ].join("\n\n")
    expect(parseResponseStream(stream)).toEqual({
      reply: "hello",
      toolCalls: [{ name: "lookup", arguments: "{}" }],
      bodyCode: "dlp_blocked",
    })
    expect(parseResponse('{"error":{"code":"content_policy_blocked"}}').bodyCode).toBe("content_policy_blocked")
  })
})

describe("prior requests and new expectations", () => {
  it("sends before items in order, each its own number of times, then the repeats of the main request", () => {
    const plan = priorPlan(
      request({
        messages: [{ role: "user", content: "main" }],
        repeat: 3,
        before: [
          { kind: "embeddings", input: ["warm"], times: 2 },
          { messages: [{ role: "user", content: "over" }], expectStatus: [429] },
        ],
      }),
    )
    expect(plan.map((item) => [item.body.kind, item.expected])).toEqual([
      ["embeddings", [200]],
      ["embeddings", [200]],
      ["chat", [429]],
      ["chat", null],
      ["chat", null],
    ])
  })

  it("requires earlier requests to answer as expected unless the case lists their statuses", () => {
    const prior = [
      { status: 200, errorCode: null, expected: null },
      { status: 429, errorCode: "rate_limited", expected: [200] },
    ]
    expect(checkExpectation(expectation({}), outcome({ prior }), newScope({}))).toEqual([
      "earlier request 2 answered 429 (rate_limited), expected 200",
    ])
    expect(checkExpectation(expectation({ priorStatuses: [200, 429] }), outcome({ prior }), newScope({}))).toEqual([])
    expect(checkExpectation(expectation({ priorStatuses: [200, 200] }), outcome({ prior }), newScope({}))).toEqual([
      "the earlier requests answered 200, 429 (rate_limited), expected 200, 200",
    ])
  })

  it("checks response headers and the embeddings count", () => {
    const seen = outcome({ headers: { "x-ellmgate-budget-warning": "80", "cache-control": "no-store" }, embeddings: 1 })
    const scope = newScope({})
    scope.captures.set("pct", "80")
    expect(
      checkExpectation(
        expectation({
          embeddings: 2,
          expectHeaders: [
            { name: "X-Ellmgate-Budget-Warning", equals: "{{capture:pct}}" },
            { name: "cache-control", includes: "no-cache" },
            { name: "x-ellmgate-budget-exceeded", absent: true },
            { name: "x-missing", includes: "x" },
          ],
        }),
        seen,
        scope,
      ),
    ).toEqual([
      'response header cache-control is "no-store", expected it to include "no-cache"',
      "response header x-missing is missing",
      "the reply carried 1 embedding(s), expected 2",
    ])
  })
})

describe("report redaction", () => {
  it("hides device enrolment tokens in failure messages", () => {
    const token = `egt_11111111-0000-4000-8000-222222222222.${"s".repeat(43)}`
    expect(redactForReport(`the engine refused ellmgate://enrol#token=${token}`, newScope({}))).toBe(
      "the engine refused ellmgate://enrol#token=<enrolment-token>",
    )
  })
})
