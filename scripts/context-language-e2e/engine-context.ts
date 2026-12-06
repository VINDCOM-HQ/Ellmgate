import { admin, CONTEXT, engine, mockEntries, mockReset, proxyReset, proxySeen, record, sleep } from "./lib"
import { compactingOf, sessionOf, tapEngineEvents } from "./engine-events"
import { engineTurn, newEngineSession } from "./wire"

const MAX_TURNS = 10
const PER_MESSAGE_TOKENS = 8000
const LARGE_TURN = "lorem ".repeat(12_000)
const SMALL_CONTEXT = 100_000
const SMALL_OUTPUT = 8_000
const USABLE = SMALL_CONTEXT - SMALL_OUTPUT

type ManagedCompaction = { auto?: boolean; threshold?: number; model?: { providerID?: string; modelID?: string } }

async function managedCompaction(): Promise<ManagedCompaction> {
  const settings = (await engine("GET", "/api/v1/settings/effective")).json as {
    document?: { compaction?: ManagedCompaction }
  } | null
  return settings?.document?.compaction ?? {}
}

async function applyPolicy(update: Record<string, unknown>): Promise<number> {
  const saved = await admin("PUT", "/api/v1/memory", update)
  await engine("POST", "/api/v1/provisioning/refreshes")
  await sleep(1500)
  return saved.status
}

async function compactionRun(): Promise<void> {
  const status = await applyPolicy({
    autoCompaction: true,
    compactionThresholdPercent: 50,
    compactionModel: { providerID: "openai-compatible", modelID: CONTEXT.compaction_model },
  })
  const managed = await managedCompaction()
  record(
    "engine receives the managed compaction policy (auto on, 0.5, compaction model)",
    status === 200 &&
      managed.auto === true &&
      managed.threshold === 0.5 &&
      managed.model?.modelID === CONTEXT.compaction_model,
    `status=${status} managed=${JSON.stringify(managed)} env_ELLMGATE_DISABLE_AUTOCOMPACT=${CONTEXT.engine_disable_autocompact_env}`,
  )
  await mockReset({
    summaryDelayMs: 3000,
    perMessageTokens: Math.ceil(LARGE_TURN.length / 4),
    contextLimit: SMALL_CONTEXT,
  })
  await proxyReset()
  const tap = tapEngineEvents()
  await sleep(500)
  const sessionId = await newEngineSession()
  const compactedAt = await (async () => {
    for (let turn = 1; turn <= MAX_TURNS; turn += 1) {
      const result = await engineTurn(sessionId, `engine turn ${turn} ${LARGE_TURN}`)
      if (result.status !== 200 || result.error) return { turn, error: JSON.stringify(result.error ?? result.status) }
      await sleep(4500)
      if (tap.events.some((event) => event.event === "session.context.compacted" && sessionOf(event) === sessionId))
        return { turn, error: "" }
    }
    return null
  })()
  tap.stop()
  const entries = await mockEntries()
  const summaries = entries.filter((entry) => entry.summary)
  const seen = (await proxySeen()).filter(
    (item) => item.path.startsWith("/api/v1/chat") || item.path.startsWith("/v1/responses"),
  )
  const allSelf = seen.length > 0 && seen.every((item) => item.request["x-ellmgate-client-compaction"] === "self")
  record(
    "engine requests carry x-ellmgate-client-compaction: self",
    allSelf,
    `chat_requests=${seen.length} values=${JSON.stringify([...new Set(seen.map((item) => item.request["x-ellmgate-client-compaction"] ?? "missing"))])}`,
  )
  const spliced = entries.some(
    (entry) => !entry.summary && entry.contents.some((content) => content.startsWith("[Context compacted")),
  )
  const flagged = seen.some((item) => item.response["x-ellmgate-context-compacted"] !== undefined)
  record(
    "gateway never compacts or splices engine requests",
    !spliced && !flagged,
    `gateway_splice_marker_upstream=${spliced} compacted_header=${flagged}`,
  )
  const turnTokens = Math.ceil(LARGE_TURN.length / 4)
  const configuredTurn = Math.ceil((USABLE * 0.5) / turnTokens)
  const defaultTurn = Math.ceil(USABLE / turnTokens)
  record(
    "engine compaction runs at the configured threshold",
    compactedAt !== null &&
      compactedAt.error === "" &&
      compactedAt.turn >= configuredTurn - 1 &&
      compactedAt.turn <= configuredTurn &&
      compactedAt.turn < defaultTurn,
    compactedAt
      ? `turn=${compactedAt.turn} expected_turn_at_50%=${configuredTurn - 1}..${configuredTurn} turn_at_default_90%=${defaultTurn} error=${compactedAt.error}`
      : `no compaction in ${MAX_TURNS} turns`,
  )
  record(
    "engine compaction uses the compaction model",
    summaries.length > 0 && summaries.every((entry) => entry.model === CONTEXT.compaction_model),
    `summary_models=${JSON.stringify(summaries.map((entry) => entry.model))}`,
  )
  record(
    "session.context.compacted is published",
    tap.events.some((event) => event.event === "session.context.compacted" && sessionOf(event) === sessionId),
    `events=${tap.events.length}`,
  )
  const marks = tap.events
    .filter((event) => event.event === "session.changed" && sessionOf(event) === sessionId)
    .map(compactingOf)
  const set = marks.some((value) => value !== null)
  const cleared = marks.length > 0 && marks[marks.length - 1] === null
  record(
    "compactingSince is set during compaction and cleared after",
    set && cleared,
    `updates=${marks.length} set=${set} cleared_last=${cleared}`,
  )
  record(
    "ELLMGATE_DISABLE_AUTOCOMPACT does not override managed auto-compaction ON",
    CONTEXT.engine_disable_autocompact_env === "1" && summaries.length > 0,
    `env=${CONTEXT.engine_disable_autocompact_env} compactions=${summaries.length}`,
  )
}

async function autoOffRun(): Promise<void> {
  const status = await applyPolicy({ autoCompaction: false })
  const managed = await managedCompaction()
  await mockReset({ perMessageTokens: PER_MESSAGE_TOKENS, contextLimit: 100_000 })
  const sessionId = await newEngineSession()
  const outcome = await (async () => {
    for (let turn = 1; turn <= MAX_TURNS; turn += 1) {
      const result = await engineTurn(sessionId, `auto off engine turn ${turn}`)
      if (result.error || result.status !== 200) return { turn, result }
    }
    return null
  })()
  await sleep(1500)
  const activity = await engine("GET", "/api/v1/sessions/activity")
  const items = (activity.json as { items?: { sessionId?: string; status?: string }[] } | null)?.items ?? []
  const state = items.find((item) => item.sessionId === sessionId)
  const summaries = (await mockEntries()).filter((entry) => entry.summary).length
  const error = outcome?.result.error as { code?: string; message?: string } | null | undefined
  record(
    "engine with managed auto off ends with the clean context_length_exceeded turn error",
    status === 200 &&
      managed.auto === false &&
      error?.code === "context_length_exceeded" &&
      (error.message ?? "").includes("too long") &&
      summaries === 0,
    `managed_auto=${managed.auto} turn=${outcome?.turn ?? "none"} error=${JSON.stringify(error)} summaries=${summaries}`,
  )
  record(
    "engine session ends idle after the overflow",
    state === undefined || state.status === "idle",
    `status=${JSON.stringify(state ?? "absent (idle)")}`,
  )
  await mockReset()
  await applyPolicy({ autoCompaction: true })
}

export async function engineContextChecks(): Promise<void> {
  await compactionRun()
  await autoOffRun()
}
