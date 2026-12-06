import { beforeEach, describe, expect, mock, test } from "bun:test"
import type { AssistantContextPolicy } from "./assistant-memory-config"
import type { CompactionTarget, ResolveCompactionTargetInput } from "./assistant-compaction-model"
import { mockAuditSigningKey } from "#lib/server/audit-signing.test-support.ts"

mockAuditSigningKey()

const TENANT = "11110000-0000-4000-8000-000000000001"

type Row = Record<string, unknown>

const schema = await import("#schema")

const messages: Row[] = [
  {
    id: "u1",
    role: "user",
    sortKey: "001",
    summary: false,
    parentMessageId: null,
    mode: null,
    finishReason: null,
    tokensInput: 0,
    tokensCacheRead: 0,
    tokensCacheWrite: 0,
  },
  {
    id: "a1",
    role: "assistant",
    sortKey: "002",
    summary: false,
    parentMessageId: "u1",
    mode: null,
    finishReason: "stop",
    tokensInput: 900,
    tokensCacheRead: 0,
    tokensCacheWrite: 0,
  },
  {
    id: "u2",
    role: "user",
    sortKey: "003",
    summary: false,
    parentMessageId: null,
    mode: null,
    finishReason: null,
    tokensInput: 0,
    tokensCacheRead: 0,
    tokensCacheWrite: 0,
  },
]
const parts: Row[] = [
  { id: "p1", messageId: "u1", type: "text", content: "How do I add a model?", metadata: null },
  { id: "p2", messageId: "a1", type: "text", content: "Open Models and choose Add.", metadata: null },
]

const inserted: Array<{ table: unknown; values: Row }> = []

function chain(resolveWith: () => unknown) {
  const node: Record<string, unknown> = {}
  const self = new Proxy(node, {
    get(_target, prop) {
      if (prop === "then")
        return (ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) =>
          Promise.resolve(resolveWith()).then(ok, fail)
      if (prop === "catch") return (fail: (e: unknown) => unknown) => Promise.resolve(resolveWith()).catch(fail)
      return () => self
    },
  })
  return self
}

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: (table: unknown) =>
        chain(() =>
          table === schema.chatMessageTable ? messages : table === schema.chatMessagePartTable ? parts : [],
        ),
    }),
    insert: (table: unknown) => ({
      values: (values: Row) => {
        inserted.push({ table, values })
        return chain(() => [{ id: `row-${inserted.length}`, ...values, createdAt: new Date(), updatedAt: new Date() }])
      },
    }),
    update: () => chain(() => []),
  }),
  withTenantDbTransaction: async () => {
    throw new Error("Tenant transaction was not expected")
  },
}))

let policy: AssistantContextPolicy = {
  autoCompaction: true,
  compactionThresholdPercent: null,
  compactionModel: null,
  extractMemories: false,
}
const summaryCalls: string[] = []
let failingModels = new Set<string>()
const ingested: string[] = []
let resolvedTarget: ((input: ResolveCompactionTargetInput) => CompactionTarget) | null = null

mock.module("#lib/server/assistant-memory-config.ts", () => ({
  loadAssistantContextPolicy: async () => policy,
}))

mock.module("#lib/server/assistant-compaction-model.ts", () => ({
  resolveAssistantCompactionTarget: async (input: ResolveCompactionTargetInput) =>
    resolvedTarget ? resolvedTarget(input) : input.session,
}))

mock.module("#lib/server/assistant-engine.ts", () => ({
  runCompactionSummary: async (input: { provider: { id: string; modelId: string }; abort?: AbortSignal }) => {
    const key = `${input.provider.id}/${input.provider.modelId}`
    summaryCalls.push(key)
    summarySignals.push(input.abort)
    if (input.abort?.aborted) throw new Error("aborted")
    if (failingModels.has(key)) throw new Error("model refused")
    return {
      text: "The user asked how to add a model.",
      usage: { promptTokens: 100, completionTokens: 20, reasoningTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      finishReason: "stop",
    }
  },
}))

mock.module("#lib/server/gateway-chat-url.ts", () => ({
  gatewayChatBaseUrl: () => "http://gw",
}))
mock.module("#lib/server/console-gateway-assertion.ts", () => ({
  consoleAssistantGateway: () => ({ serviceToken: "service-token", assert: async () => "assertion" }),
}))
mock.module("#lib/server/usage-attribution.ts", () => ({
  resolveUsageAttribution: async () => ({ departmentId: null, costCentre: null, membershipId: null }),
}))
mock.module("#lib/server/chat-enterprise.ts", () => ({
  calculateCostMicroCents: () => 0,
  upsertDailyUsage: async () => undefined,
}))
const emitted: Array<{ audience: { tenantId: string; userId: string }; type: unknown }> = []
mock.module("#lib/server/chat-utils.ts", () => ({
  generateSortKey: () => `k-${Math.random()}`,
}))
mock.module("#lib/server/assistant-wire.ts", () => ({
  toAssistantMessage: (row: { id: string }) => ({ id: row.id }),
}))
mock.module("#lib/server/assistant-events.ts", () => ({
  emitAssistantEvent: (audience: { tenantId: string; userId: string }, event: Record<string, unknown>) => {
    emitted.push({ audience, type: event.type })
  },
}))
mock.module("#lib/server/memory-service.ts", () => ({
  MemoryService: {
    ingestMemory: async (_tenantId: string, _userId: string, entry: { content: string }) => {
      ingested.push(entry.content)
      return "memory-id"
    },
  },
}))

const { compactAssistantSession } = await import("./assistant-compaction-run")

const SESSION_MODEL = { providerId: "openai", modelId: "gpt-session" }

const summarySignals: Array<AbortSignal | undefined> = []

function run(sessionId: string, abort?: AbortSignal) {
  return compactAssistantSession({
    abort,
    auth: { tenantId: TENANT, userId: "user-1", email: "a@b.test" } as never,
    userId: "user-1",
    sessionId,
    turnId: "66660000-0000-4000-8000-000000000006",
    parentUserMessageId: "u2",
    providerId: SESSION_MODEL.providerId,
    modelId: SESSION_MODEL.modelId,
    providerConfig: { apiKey: "k" },
    contextLimit: 128_000,
    outputLimit: 8_192,
    personaName: "assistant",
    auto: false,
    requestIp: "127.0.0.1",
    allowedModels: async () => [],
  })
}

const CHEAP: CompactionTarget = {
  providerId: "anthropic",
  modelId: "claude-haiku-4-5",
  providerConfig: { apiKey: "k" },
  contextLimit: 200_000,
  outputLimit: 8_192,
}

function usageModels(): string[] {
  return inserted
    .filter((entry) => entry.table === schema.auditTrailTable && entry.values.action === "assistant_compaction")
    .map((entry) => {
      const details = entry.values.details as { modelProvider: string; modelId: string }
      return `${details.modelProvider}/${details.modelId}`
    })
}

function consoleUsageWrites(): number {
  return inserted.filter((entry) => entry.table === schema.tokenUsageEventTable).length
}

beforeEach(() => {
  policy = { autoCompaction: true, compactionThresholdPercent: null, compactionModel: null, extractMemories: false }
  summaryCalls.length = 0
  failingModels = new Set()
  ingested.length = 0
  inserted.length = 0
  resolvedTarget = null
  emitted.length = 0
  summarySignals.length = 0
})

describe("compaction under an active turn", () => {
  test("publishes its events to the caller's own tenant and user", async () => {
    await run("s-events")
    expect(emitted.map((entry) => entry.type)).toEqual(["message.created", "session.context.compacted"])
    expect(emitted.every((entry) => entry.audience.tenantId === TENANT && entry.audience.userId === "user-1")).toBe(
      true,
    )
  })

  test("passes the turn's abort signal to the summary call", async () => {
    const controller = new AbortController()
    await run("s-signal", controller.signal)
    expect(summarySignals).toEqual([controller.signal])
  })

  test("stops without trying another model and writes nothing once the turn is cancelled", async () => {
    resolvedTarget = () => CHEAP
    const controller = new AbortController()
    controller.abort()
    const result = await run("s-cancelled", controller.signal)
    expect(result.compacted).toBe(false)
    expect(summaryCalls).toEqual(["anthropic/claude-haiku-4-5"])
    expect(usageModels()).toEqual([])
    expect(emitted).toEqual([])
  })
})

describe("compactAssistantSession", () => {
  test("summarises with the conversation's own model when the policy names none", async () => {
    const result = await run("s1")
    expect(result.compacted).toBe(true)
    expect(summaryCalls).toEqual(["openai/gpt-session"])
    expect(usageModels()).toEqual(["openai/gpt-session"])
    expect(consoleUsageWrites()).toBe(0)
  })

  test("summarises with the policy's compaction model and bills it to that model", async () => {
    policy = { ...policy, compactionModel: { providerId: CHEAP.providerId, modelId: CHEAP.modelId } }
    resolvedTarget = () => CHEAP
    const result = await run("s2")
    expect(result.compacted).toBe(true)
    expect(summaryCalls).toEqual(["anthropic/claude-haiku-4-5"])
    expect(usageModels()).toEqual(["anthropic/claude-haiku-4-5"])
  })

  test("falls back to the conversation's own model when the compaction model fails", async () => {
    resolvedTarget = () => CHEAP
    failingModels = new Set(["anthropic/claude-haiku-4-5"])
    const result = await run("s3")
    expect(result.compacted).toBe(true)
    expect(summaryCalls).toEqual(["anthropic/claude-haiku-4-5", "openai/gpt-session"])
    expect(usageModels()).toEqual(["openai/gpt-session"])
  })

  test("passes the policy model and the caller's allowed models to the resolver", async () => {
    policy = { ...policy, compactionModel: { providerId: CHEAP.providerId, modelId: CHEAP.modelId } }
    const seen: ResolveCompactionTargetInput[] = []
    resolvedTarget = (input) => {
      seen.push(input)
      return input.session
    }
    await run("s4")
    expect(seen).toHaveLength(1)
    expect(seen[0]!.tenantId).toBe(TENANT)
    expect(seen[0]!.policyModel).toEqual({ providerId: CHEAP.providerId, modelId: CHEAP.modelId })
    expect(seen[0]!.session.providerId).toBe(SESSION_MODEL.providerId)
  })

  test("reports no compaction when every model fails", async () => {
    failingModels = new Set(["openai/gpt-session"])
    const result = await run("s5")
    expect(result).toEqual({ compacted: false })
    expect(usageModels()).toEqual([])
  })

  test("does not extract a memory when personalisation is off, even with auto-extraction on", async () => {
    policy = { ...policy, extractMemories: false }
    await run("s6")
    expect(ingested).toEqual([])
  })

  test("extracts a memory when personalisation and auto-extraction are both on", async () => {
    policy = { ...policy, extractMemories: true }
    await run("s7")
    await Promise.resolve()
    expect(ingested).toEqual(["The user asked how to add a model."])
  })
})
