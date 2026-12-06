import {
  admin,
  CONTEXT,
  gateway,
  mockEntries,
  mockReset,
  parseJson,
  POLICY_SETTLE_MS,
  psql,
  record,
  sleep,
  sseEvents,
  type MockEntry,
} from "./lib"
import { nativeTurn, newGatewaySession } from "./wire"

const FRIENDLY = "This conversation is too long for the selected model. Compact it or start a new session."
const PER_MESSAGE_TOKENS = 8000
const MAX_TURNS = 9

type Message = { role: string; content: string }

function leadingSystemCount(roles: string[]): number {
  const index = roles.findIndex((role) => role !== "system")
  return index === -1 ? roles.length : index
}

function splicedShape(entry: MockEntry, history: Message[]): { ok: boolean; evidence: string } {
  const prefix = leadingSystemCount(entry.roles)
  const rest = entry.roles.slice(prefix)
  const contents = entry.contents.slice(prefix)
  const marker = rest[0] === "user" && (contents[0] ?? "").startsWith("[Context compacted")
  const summary = rest[1] === "assistant" && (contents[1] ?? "").includes("## Compaction Summary")
  const tail = history.slice(-(rest.length - 2)).map((message) => message.content)
  const tailMatches = rest.length - 2 > 0 && JSON.stringify(contents.slice(2)) === JSON.stringify(tail)
  const noLaterSystem = !rest.includes("system")
  return {
    ok: prefix > 0 && marker && summary && tailMatches && noLaterSystem,
    evidence: `system_prefix=${prefix} marker=${marker} summary=${summary} kept=${rest.length - 2} tail_matches=${tailMatches} later_system=${!noLaterSystem}`,
  }
}

async function setPolicy(update: Record<string, unknown>): Promise<number> {
  const saved = await admin("PUT", "/api/v1/memory", update)
  await sleep(POLICY_SETTLE_MS)
  return saved.status
}

async function compactionRun(): Promise<void> {
  const status = await setPolicy({
    autoCompaction: true,
    compactionThresholdPercent: 50,
    compactionModel: { providerID: "openai-compatible", modelID: CONTEXT.compaction_model },
  })
  record("context policy saved (auto on, 50%, compaction model)", status === 200, `status=${status}`)
  const since = await psql(CONTEXT.admin_db_url, "select now()::text")
  await mockReset({ perMessageTokens: PER_MESSAGE_TOKENS })
  const sessionId = await newGatewaySession()
  const history: Message[] = []
  const found = await (async () => {
    for (let turn = 1; turn <= MAX_TURNS; turn += 1) {
      history.push({ role: "user", content: `gateway turn ${turn} ${"words ".repeat(20)}` })
      const before = (await mockEntries()).length
      const reply = await nativeTurn(sessionId, history)
      const events = sseEvents(reply.reply.text)
      const entries = (await mockEntries()).slice(before)
      if (reply.status !== 200) return { turn, reply, events, entries, failed: true }
      if (events.some((frame) => frame.event === "compaction")) return { turn, reply, events, entries, failed: false }
      history.push({ role: "assistant", content: reply.text })
    }
    return null
  })()
  record(
    "conversation grows until gateway compaction triggers",
    found !== null && !found.failed,
    found ? `turn=${found.turn} status=${found.reply.status}` : `no compaction in ${MAX_TURNS} turns`,
  )
  if (!found || found.failed) return
  const summaryCalls = found.entries.filter((entry) => entry.summary)
  const conversation = found.entries.filter((entry) => !entry.summary)
  const upstream = conversation[0]
  const shape = upstream ? splicedShape(upstream, history) : { ok: false, evidence: "no upstream call" }
  record("triggering turn is sent compacted: system prefix, summary, kept tail", shape.ok, shape.evidence)
  const notice = found.events.find((frame) => frame.event === "compaction")
  const message = String(parseJson(notice?.data ?? "")?.message ?? "")
  record(
    "native SSE carries a compaction event",
    message === "Earlier messages were summarised to make room.",
    `message=${JSON.stringify(message)}`,
  )
  record(
    "summary call uses the configured compaction model",
    summaryCalls.length > 0 && summaryCalls.every((entry) => entry.model === CONTEXT.compaction_model),
    `summary_models=${JSON.stringify(summaryCalls.map((entry) => entry.model))}`,
  )
  await sleep(4000)
  const usage = await psql(
    CONTEXT.admin_db_url,
    `select count(*) from token_usage_event where model ilike '%${CONTEXT.compaction_model}%' and created_at > '${since}'`,
  )
  const logs = await psql(
    CONTEXT.admin_db_url,
    `select count(*) from gateway_request_log where model ilike '%${CONTEXT.compaction_model}%' and recorded_at > '${since}'`,
  )
  record(
    "summary call is metered in the console",
    Number(usage) > 0 || Number(logs) > 0,
    `usage_events=${usage} request_logs=${logs}`,
  )
  const stored = await gateway("GET", `/api/v1/sessions/${sessionId}/messages`)
  const kept = history.slice(-3).map((item) => item.content)
  const survived =
    kept.every((content) => stored.text.includes(content.trim())) && stored.text.includes("Compaction Summary")
  const firstGone = !stored.text.includes(history[0]?.content.trim() ?? "")
  record(
    "kept messages and summary survive in the gateway DB",
    stored.status === 200 && survived && firstGone,
    `status=${stored.status} kept_present=${survived} compacted_removed=${firstGone}`,
  )
}

async function autoOffRun(): Promise<void> {
  const status = await setPolicy({ autoCompaction: false })
  await mockReset({ perMessageTokens: PER_MESSAGE_TOKENS, contextLimit: 100_000 })
  const sessionId = await newGatewaySession()
  const history: Message[] = []
  const outcome = await (async () => {
    for (let turn = 1; turn <= MAX_TURNS; turn += 1) {
      history.push({ role: "user", content: `auto off turn ${turn}` })
      const reply = await nativeTurn(sessionId, history)
      const frames = sseEvents(reply.reply.text)
      const compacted = frames.some((frame) => frame.event === "compaction")
      const errorFrame = frames.find((frame) => frame.event === "error")
      if (compacted || reply.status !== 200 || errorFrame) return { turn, reply, compacted, errorFrame }
      history.push({ role: "assistant", content: reply.text })
    }
    return null
  })()
  const summaries = (await mockEntries()).filter((entry) => entry.summary).length
  record(
    "auto compaction off: no compaction past the threshold",
    status === 200 && outcome !== null && !outcome.compacted && outcome.turn >= 6 && summaries === 0,
    `policy_status=${status} stopped_at_turn=${outcome?.turn ?? "none"} compaction_event=${outcome?.compacted ?? false} summary_calls=${summaries}`,
  )
  const body = (outcome?.reply.reply.json ?? {}) as { error?: unknown; code?: unknown }
  const frame = parseJson(outcome?.errorFrame?.data ?? "")
  const asHttp =
    outcome?.reply.status === 400 &&
    body.code === "context_length_exceeded" &&
    body.error === FRIENDLY &&
    outcome.reply.reply.headers.get("x-ellmgate-error-code") === "context_length_exceeded"
  const asFrame =
    outcome?.reply.status === 200 && frame?.code === "context_length_exceeded" && frame.message === FRIENDLY
  record(
    "provider overflow reaches the native client with context_length_exceeded and the friendly message",
    asHttp || asFrame,
    `status=${outcome?.reply.status} delivered_as=${asHttp ? "http_400" : asFrame ? "sse_error_frame" : "neither"} body=${outcome?.reply.reply.text.slice(0, 200)}`,
  )
  await mockReset({ forceOverflow: true })
  const streamed = await gateway("POST", "/v1/chat/completions", {
    model: CONTEXT.small_model,
    stream: true,
    messages: [{ role: "user", content: "overflow" }],
  })
  const streamedFrame = parseJson(sseEvents(streamed.text).find((item) => item.event === "error")?.data ?? "")
  const streamedHttp = ((streamed.json as { error?: { code?: string; message?: string } } | null)?.error ?? {}) as {
    code?: string
    message?: string
  }
  record(
    "provider overflow reaches the streaming OpenAI client with context_length_exceeded",
    (streamed.status === 400 && streamedHttp.code === "context_length_exceeded" && streamedHttp.message === FRIENDLY) ||
      (streamed.status === 200 &&
        streamedFrame?.code === "context_length_exceeded" &&
        streamedFrame.message === FRIENDLY),
    `status=${streamed.status} body=${JSON.stringify(streamed.text.slice(0, 200))}`,
  )
  const openai = await gateway("POST", "/v1/chat/completions", {
    model: CONTEXT.small_model,
    messages: [{ role: "user", content: "overflow" }],
  })
  const error = ((openai.json as { error?: { code?: string; message?: string; type?: string } } | null)?.error ??
    {}) as { code?: string; message?: string; type?: string }
  record(
    "provider overflow reaches the OpenAI client as 400 context_length_exceeded",
    openai.status === 400 &&
      error.code === "context_length_exceeded" &&
      error.message === FRIENDLY &&
      error.type === "invalid_request_error",
    `status=${openai.status} body=${openai.text.slice(0, 200)}`,
  )
  await mockReset()
  await setPolicy({ autoCompaction: true })
}

export async function gatewayContextChecks(): Promise<void> {
  await compactionRun()
  await autoOffRun()
}
