import { afterEach, describe, expect, it } from "bun:test"
import { CONTROL_HEADER, Upstream, type JournalEntry } from "./server"

const TOKEN = "control-token-for-tests"
const running: Upstream[] = []

function start(relay: Upstream | null = null): Upstream {
  const upstream = new Upstream({
    port: 0,
    controlToken: TOKEN,
    relay: relay === null ? null : { openai: `${relay.url}/openai`, anthropic: `${relay.url}/anthropic` },
  })
  upstream.start()
  running.push(upstream)
  return upstream
}

async function control(upstream: Upstream, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${upstream.url}/__control/${path}`, {
    ...init,
    headers: { [CONTROL_HEADER]: TOKEN, "content-type": "application/json" },
  })
}

async function journal(upstream: Upstream): Promise<JournalEntry[]> {
  const body = (await (await control(upstream, "journal")).json()) as { entries: JournalEntry[] }
  return body.entries
}

function chat(upstream: Upstream, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${upstream.url}/openai/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  })
}

afterEach(() => {
  for (const upstream of running.splice(0)) upstream.stop()
})

describe("scripted upstream", () => {
  it("answers from the script by model alias and journals the exact body", async () => {
    const upstream = start()
    await control(upstream, "script", {
      method: "POST",
      body: JSON.stringify([{ model: "primary", text: "hello from the fake" }]),
    })
    const response = await chat(upstream, { model: "conformance-primary", messages: [{ role: "user", content: "hi" }] })
    expect(response.status).toBe(200)
    const body = (await response.json()) as { choices: { message: { content: string } }[] }
    expect(body.choices[0]?.message.content).toBe("hello from the fake")
    const entries = await journal(upstream)
    expect(entries).toHaveLength(1)
    expect(entries[0]?.body).toContain('"content":"hi"')
  })

  it("streams OpenAI chunks split at the scripted size and ends with DONE", async () => {
    const upstream = start()
    await control(upstream, "script", { method: "POST", body: JSON.stringify([{ text: "abcdef", chunkSize: 2 }]) })
    const response = await chat(upstream, {
      model: "conformance-primary",
      stream: true,
      messages: [{ role: "user", content: "x" }],
    })
    const text = await response.text()
    expect(text).toContain('"content":"ab"')
    expect(text).toContain('"content":"ef"')
    expect(text.trim().endsWith("data: [DONE]")).toBe(true)
  })

  it("encodes Anthropic tool use without streaming", async () => {
    const upstream = start()
    await control(upstream, "script", {
      method: "POST",
      body: JSON.stringify([{ toolCalls: [{ name: "bash", arguments: { command: "ls" } }] }]),
    })
    const response = await fetch(`${upstream.url}/anthropic/v1/messages`, {
      method: "POST",
      body: JSON.stringify({ model: "conformance-primary", messages: [] }),
    })
    const body = (await response.json()) as { stop_reason: string; content: { type: string; input: unknown }[] }
    expect(body.stop_reason).toBe("tool_use")
    expect(body.content.at(0)).toMatchObject({ type: "tool_use", input: { command: "ls" } })
  })

  it("fails loudly when no scripted reply matches", async () => {
    const upstream = start()
    const response = await chat(upstream, { model: "conformance-primary", messages: [] })
    expect(response.status).toBe(500)
  })

  it("refuses control calls without the control token", async () => {
    const upstream = start()
    expect((await fetch(`${upstream.url}/__control/journal`)).status).toBe(403)
  })
})

describe("relay upstream", () => {
  it("forwards the body and auth header, journals the body and never the header", async () => {
    const target = start()
    await control(target, "script", { method: "POST", body: JSON.stringify([{ text: "relayed" }]) })
    const relay = start(target)
    const response = await chat(
      relay,
      { model: "conformance-primary", messages: [] },
      { authorization: "Bearer relay-test-key" },
    )
    expect(
      ((await response.json()) as { choices: { message: { content: string } }[] }).choices[0]?.message.content,
    ).toBe("relayed")
    const entries = await journal(relay)
    expect(entries).toHaveLength(1)
    expect(JSON.stringify(entries)).not.toContain("relay-test-key")
  })
})
