import { beforeEach, describe, expect, it, mock } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { ApiError } from "#lib/server/api-utils.ts"
import { SUPPORTED_ENGINE_CONTRACT } from "#lib/server/agent-update-status.ts"

const HOME_TENANT = "a1000000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "f9000000-0000-4000-8000-000000000009"
const HOME_USER = "b1000000-0000-4000-8000-000000000001"

type Op = { kind: "insert" | "delete"; tenantScope: string; values?: Record<string, unknown> }

const state: {
  ops: Op[]
  prunes: string[]
  fail: boolean
  failInsert: boolean
  warnings: Array<Record<string, unknown>>
} = { ops: [], prunes: [], fail: false, failInsert: false, warnings: [] }

const fakeTx = (tenantScope: string) => {
  const inserted = { value: false }
  const chain = { from: () => chain, where: () => chain, orderBy: () => chain, limit: () => chain }
  return {
    insert: () => ({
      values: (values: Record<string, unknown>) => ({
        onConflictDoUpdate: async () => {
          if (state.failInsert) throw new Error("duplicate key value violates unique constraint: secret-host")
          state.ops.push({ kind: "insert", tenantScope, values })
          inserted.value = true
        },
      }),
    }),
    select: () => chain,
    delete: () => ({
      where: async () => {
        if (inserted.value) {
          state.prunes.push(tenantScope)
          return
        }
        state.ops.push({ kind: "delete", tenantScope })
      },
    }),
  }
}

mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    warn: (_message: string, context: Record<string, unknown>) => {
      state.warnings.push(context)
    },
    error: () => {},
    info: () => {},
    debug: () => {},
  },
}))

mock.module("#db", () => ({
  withTenantDbTransaction: async (tenantId: string, callback: (tx: ReturnType<typeof fakeTx>) => Promise<unknown>) => {
    if (state.fail) throw new Error("database unavailable")
    return callback(fakeTx(tenantId))
  },
}))

const {
  auditDeviceKey,
  auditBatchHasUnknownContent,
  clientFromHeader,
  configDeviceKey,
  noteConfigContract,
  parseDeviceAuditBatch,
  signalContext,
  signalMatchesRegistration,
} = await import("./client-compatibility-signals")

const Fixture = z.object({ valid: z.array(z.object({ value: z.record(z.string(), z.unknown()) })).min(1) })
const VALID_BATCH = Fixture.parse(
  JSON.parse(
    readFileSync(join(import.meta.dir, "../../../../platform-core/test/fixtures/device-api/audit-batch.json"), "utf8"),
  ),
).valid[0]?.value as {
  deviceId: string
  agentType: string
  events: Array<{ sequence: number; event: Record<string, unknown> }>
}
const FIRST = VALID_BATCH.events[0] ?? { sequence: 0, event: {} }

const withEvent = (event: Record<string, unknown>) => ({ ...VALID_BATCH, events: [{ sequence: 0, event }] })
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value))
const request = (headers: Record<string, string> = {}) => new Request("http://localhost/x", { headers })
const homeContext = () =>
  signalContext(request({ "x-ellmgate-client": "tui/1.3.0; api=1; rev=1" }), HOME_TENANT, HOME_USER)

async function rejection(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run()
  } catch (error) {
    return error
  }
  return undefined
}

beforeEach(() => {
  state.ops = []
  state.prunes = []
  state.fail = false
  state.failInsert = false
  state.warnings = []
})

const admitAll = async () => true
const admitNone = async () => false

describe("clientFromHeader", () => {
  it("reads the app and version the engine sends on every console request", () => {
    expect(clientFromHeader("desktop/1.2.0; api=1; rev=1")).toEqual({ agentType: "desktop", version: "1.2.0" })
    expect(clientFromHeader("tui/1.1.0-dev.202612090000; api=1; rev=1")).toEqual({
      agentType: "tui",
      version: "1.1.0-dev.202612090000",
    })
  })

  it("keeps nothing it cannot validate", () => {
    expect(clientFromHeader(null)).toEqual({ agentType: null, version: null })
    expect(clientFromHeader("no-slash")).toEqual({ agentType: null, version: null })
    expect(clientFromHeader("TUI/<script>")).toEqual({ agentType: null, version: null })
    expect(clientFromHeader("tui/1.0.0\r\nx: y")).toEqual({ agentType: "tui", version: null })
  })
})

describe("auditBatchHasUnknownContent", () => {
  it("is false for a batch this console accepts", () => {
    expect(auditBatchHasUnknownContent(VALID_BATCH)).toBe(false)
  })

  it("is true for an action this console does not know", () => {
    expect(auditBatchHasUnknownContent(withEvent({ ...FIRST.event, action: "teleported" }))).toBe(true)
  })

  it("is true for a field this console does not know", () => {
    expect(auditBatchHasUnknownContent({ ...VALID_BATCH, compression: "zstd" })).toBe(true)
    expect(auditBatchHasUnknownContent({ ...VALID_BATCH, events: [{ ...FIRST, compressed: true }] })).toBe(true)
  })

  it("is false for content that is simply malformed", () => {
    expect(auditBatchHasUnknownContent(withEvent({ ...FIRST.event, timestamp: "yesterday" }))).toBe(false)
    expect(auditBatchHasUnknownContent({ deviceId: VALID_BATCH.deviceId, agentType: "tui" })).toBe(false)
    expect(auditBatchHasUnknownContent("not an object")).toBe(false)
  })
})

describe("parseDeviceAuditBatch", () => {
  it("returns a valid batch and records nothing", async () => {
    const body = await parseDeviceAuditBatch(bytes(VALID_BATCH), homeContext(), admitAll)
    expect(body.deviceId).toBe(VALID_BATCH.deviceId)
    expect(state.ops).toEqual([])
  })

  it("still refuses a batch with an unknown action, and records the reason for the caller's tenant only", async () => {
    const error = await rejection(() =>
      parseDeviceAuditBatch(bytes(withEvent({ ...FIRST.event, action: "teleported" })), homeContext(), admitAll),
    )
    expect(error instanceof ApiError && error.status === 400).toBe(true)
    expect(state.ops).toHaveLength(1)
    expect(state.prunes).toEqual([HOME_TENANT, HOME_TENANT])
    expect(state.ops[0]).toMatchObject({
      kind: "insert",
      tenantScope: HOME_TENANT,
      values: {
        tenantId: HOME_TENANT,
        source: "audit_batch",
        deviceKey: auditDeviceKey(HOME_USER, VALID_BATCH.deviceId),
        userId: HOME_USER,
        agentType: "tui",
        clientVersion: "1.3.0",
        reason: "audit_content_unknown",
      },
    })
    expect(JSON.stringify(state.ops[0]?.values)).not.toContain("teleported")
    expect(state.ops.some((op) => op.tenantScope === FOREIGN_TENANT)).toBe(false)
  })

  it("records an event id this console does not know and still refuses it", async () => {
    const error = await rejection(() =>
      parseDeviceAuditBatch(bytes(withEvent({ ...FIRST.event, eventId: 1000 })), homeContext(), admitAll),
    )
    expect(error instanceof ApiError && error.status === 400).toBe(true)
    expect(state.ops[0]?.values).toMatchObject({ reason: "audit_event_id_unknown", source: "audit_batch" })
  })

  it("records nothing for a device bound to another account, and keeps the 400", async () => {
    for (const event of [
      { ...FIRST.event, action: "teleported" },
      { ...FIRST.event, eventId: 1000 },
    ]) {
      const error = await rejection(() => parseDeviceAuditBatch(bytes(withEvent(event)), homeContext(), admitNone))
      expect(error instanceof ApiError && error.status === 400).toBe(true)
    }
    expect(state.ops).toEqual([])
  })

  it("records nothing when the device binding cannot be checked, and keeps the 400", async () => {
    const failing = async () => {
      throw new Error("binding lookup failed")
    }
    const error = await rejection(() =>
      parseDeviceAuditBatch(bytes(withEvent({ ...FIRST.event, action: "teleported" })), homeContext(), failing),
    )
    expect(error instanceof ApiError && error.status === 400).toBe(true)
    expect(state.ops).toEqual([])
  })

  it("logs only the error name when a signal cannot be stored", async () => {
    state.failInsert = true
    await rejection(() =>
      parseDeviceAuditBatch(bytes(withEvent({ ...FIRST.event, action: "teleported" })), homeContext(), admitAll),
    )
    expect(state.warnings).toEqual([{ tenantId: HOME_TENANT, source: "audit_batch", error: "Error" }])
    expect(JSON.stringify(state.warnings)).not.toContain("secret-host")
  })

  it("records nothing for a malformed batch or one without a usable device id", async () => {
    await rejection(() =>
      parseDeviceAuditBatch(bytes(withEvent({ ...FIRST.event, timestamp: "yesterday" })), homeContext(), admitAll),
    )
    await rejection(() =>
      parseDeviceAuditBatch(
        bytes({ ...withEvent({ ...FIRST.event, action: "x" }), deviceId: "has spaces" }),
        homeContext(),
        admitAll,
      ),
    )
    await rejection(() => parseDeviceAuditBatch(new TextEncoder().encode("{not json"), homeContext(), admitAll))
    expect(state.ops).toEqual([])
  })

  it("keeps the original 400 when the signal cannot be stored", async () => {
    state.fail = true
    const error = await rejection(() =>
      parseDeviceAuditBatch(bytes(withEvent({ ...FIRST.event, action: "teleported" })), homeContext(), admitAll),
    )
    expect(error instanceof ApiError && error.status === 400).toBe(true)
  })
})

describe("noteConfigContract", () => {
  const configRequest = (contract: string | null) =>
    request({
      "x-ellmgate-client": "desktop/1.3.0; api=1; rev=1",
      ...(contract === null ? {} : { "x-ellmgate-config-contract": contract }),
    })

  it("records a config request that asks for a newer contract than the console supports", async () => {
    const newer = configRequest(String(SUPPORTED_ENGINE_CONTRACT + 1))
    await noteConfigContract(newer, signalContext(newer, HOME_TENANT, HOME_USER), "laptop-1")
    expect(state.ops).toEqual([
      {
        kind: "insert",
        tenantScope: HOME_TENANT,
        values: expect.objectContaining({
          source: "config_request",
          reason: "config_contract_newer",
          agentType: "desktop",
          clientVersion: "1.3.0",
          deviceKey: configDeviceKey(HOME_USER, "desktop", "laptop-1"),
        }),
      },
    ])
  })

  it.each([[String(SUPPORTED_ENGINE_CONTRACT)], ["1"], [null]])(
    "clears the device's signal when it reports contract %p",
    async (contract) => {
      const current = configRequest(contract)
      await noteConfigContract(current, signalContext(current, HOME_TENANT, HOME_USER), "laptop-1")
      expect(state.ops).toEqual([{ kind: "delete", tenantScope: HOME_TENANT }])
    },
  )

  it("keys audit signals per user so one account cannot overwrite another's", () => {
    expect(auditDeviceKey(HOME_USER, "device-1")).toMatch(/^aud-[0-9a-f]{40}$/)
    expect(auditDeviceKey(HOME_USER, "device-1")).not.toBe(auditDeviceKey("other-user", "device-1"))
  })

  it("never stores the hostname itself", () => {
    const key = configDeviceKey(HOME_USER, "desktop", "secret-host")
    expect(key).toMatch(/^cfg-[0-9a-f]{40}$/)
    expect(key).not.toContain("secret-host")
  })
})

describe("signalMatchesRegistration", () => {
  const signal = {
    source: "audit_batch" as const,
    userId: HOME_USER,
    agentType: "tui",
    clientVersion: "1.3.0",
    reason: "audit_content_unknown",
    seenCount: 1,
    firstSeenAt: "2026-12-09T00:00:00.000Z",
    lastSeenAt: "2026-12-09T00:00:00.000Z",
  }

  it("matches the same user, app and engine version", () => {
    expect(signalMatchesRegistration(signal, { userId: HOME_USER, agentType: "tui", engineVersion: "1.3.0" })).toBe(
      true,
    )
  })

  it("does not match another user, app or version, or a signal without a version", () => {
    expect(signalMatchesRegistration(signal, { userId: "other", agentType: "tui", engineVersion: "1.3.0" })).toBe(false)
    expect(signalMatchesRegistration(signal, { userId: HOME_USER, agentType: "desktop", engineVersion: "1.3.0" })).toBe(
      false,
    )
    expect(signalMatchesRegistration(signal, { userId: HOME_USER, agentType: "tui", engineVersion: "1.2.0" })).toBe(
      false,
    )
    expect(
      signalMatchesRegistration(
        { ...signal, clientVersion: null },
        { userId: HOME_USER, agentType: "tui", engineVersion: null },
      ),
    ).toBe(false)
  })
})
