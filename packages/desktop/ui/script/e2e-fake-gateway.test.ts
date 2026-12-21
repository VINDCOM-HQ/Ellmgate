import { describe, expect, test } from "bun:test"
import {
  answerGatewayRequest,
  developerProviders,
  FAKE_REPLY,
  fakeModelEnvironment,
  promptTokens,
  scriptedReply,
  turnStream,
} from "./e2e-fake-gateway"

const TOKEN = "fake-token"
const TURNS_URL = "http://127.0.0.1:1/api/v1/sessions/0b7c6a3e-0000-4000-8000-000000000001/turns"

const turn = (...contents: Array<[string, string]>) => ({
  model: "gpt-5-nano",
  messages: contents.map(([role, content]) => ({ role, content })),
})

const post = (body: unknown, authorization = `Bearer ${TOKEN}`, url = TURNS_URL) =>
  new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", authorization },
    body: JSON.stringify(body),
  })

function framesOf(stream: string) {
  return stream
    .trim()
    .split("\n\n")
    .map((block) => {
      const [eventLine = "", dataLine = ""] = block.split("\n")
      return { event: eventLine.replace("event: ", ""), data: JSON.parse(dataLine.replace("data: ", "")) }
    })
}

describe("scriptedReply", () => {
  test("echoes the token after 'Reply with exactly:' in the last user message", () => {
    const body = turn(
      ["system", "be brief"],
      ["user", "Reply with exactly: OLD"],
      ["user", "Reply with exactly: E2E_OK_1"],
    )
    expect(scriptedReply(body)).toBe("E2E_OK_1")
  })

  test("answers anything else with the fixed reply", () => {
    expect(scriptedReply(turn(["user", "hello"]))).toBe(FAKE_REPLY)
    expect(scriptedReply(turn())).toBe(FAKE_REPLY)
  })
})

describe("turnStream", () => {
  test("streams the reply, its usage and a stop in the gateway turn protocol", () => {
    const body = turn(["user", "Reply with exactly: MARK"])
    expect(framesOf(turnStream(body))).toEqual([
      { event: "turn.text.appended", data: { content: "MARK" } },
      { event: "turn.usage.reported", data: { promptTokens: promptTokens(body), completionTokens: 1 } },
      { event: "turn.finished", data: { finishReason: "stop" } },
    ])
  })

  test("counts prompt tokens from the message characters and never reports zero", () => {
    expect(promptTokens(turn(["user", "x".repeat(40)]))).toBe(10)
    expect(promptTokens(turn())).toBe(1)
  })
})

describe("answerGatewayRequest", () => {
  test("answers a turn with an event stream", async () => {
    const response = await answerGatewayRequest(post(turn(["user", "hi"])), TOKEN)
    expect(response.status).toBe(200)
    expect(response.headers.get("content-type")).toBe("text/event-stream")
    expect(await response.text()).toContain(FAKE_REPLY)
  })

  test("refuses a wrong bearer token", async () => {
    const response = await answerGatewayRequest(post(turn(), "Bearer other"), TOKEN)
    expect(response.status).toBe(401)
    expect(response.headers.get("x-ellmgate-error-code")).toBe("unauthorized")
  })

  test("refuses other paths and methods", async () => {
    expect((await answerGatewayRequest(post(turn(), undefined, "http://127.0.0.1:1/api/v1/mcp"), TOKEN)).status).toBe(
      404,
    )
    expect((await answerGatewayRequest(new Request(TURNS_URL), TOKEN)).status).toBe(404)
  })

  test("refuses a body that is not a turn", async () => {
    expect((await answerGatewayRequest(post({ nope: true }), TOKEN)).status).toBe(400)
  })
})

describe("fakeModelEnvironment", () => {
  test("points the debug engine at the fake gateway and offers the test models", () => {
    const env = fakeModelEnvironment({ url: "http://127.0.0.1:9", token: "t" })
    expect(env.ELLMGATE_ALLOW_LOCAL_HTTP).toBe("true")
    expect(env.ELLMGATE_GATEWAY_URL).toBe("http://127.0.0.1:9")
    expect(env.ELLMGATE_GATEWAY_TOKEN).toBe("t")
    expect(JSON.parse(env.ELLMGATE_DEV_PROVIDERS ?? "")).toEqual(developerProviders())
  })

  test("offers every test model with its context window", () => {
    expect(developerProviders()).toEqual({
      openai: {
        name: "OpenAI",
        defaultModel: "gpt-5-nano",
        models: {
          "gpt-5-nano": { name: "GPT-5 Nano", limit: { context: 128_000, output: 16_000 } },
          "gpt-5-mini": { name: "GPT-5 Mini", limit: { context: 128_000, output: 16_000 } },
        },
      },
    })
  })
})
