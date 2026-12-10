import { beforeEach, describe, expect, it, mock } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { ApiError } from "#lib/server/api-utils.ts"
import { createMemoryDedupeStore, useDedupeStore } from "#lib/server/operational-log-idempotency.ts"

const HOME_TENANT = "a1000000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "f9000000-0000-4000-8000-000000000009"
const HOME_USER = "b1000000-0000-4000-8000-000000000001"
const FOREIGN_USER = "b9000000-0000-4000-8000-000000000009"

type SignalOp = { kind: "insert" | "delete"; tenantScope: string; values?: Record<string, unknown> }

const state: {
  caller: "home" | "foreign" | "signed_out" | "refused"
  ops: SignalOp[]
  ingested: number
  boundCaller: string | null
} = { caller: "home", ops: [], ingested: 0, boundCaller: null }

const callerFor = (tenantId: string, userId: string) => ({
  kind: "continue" as const,
  auth: { tenantId, userId: `idp-${userId}`, email: "member@corp.example", roles: [], session: null },
  user: { id: userId, email: "member@corp.example" },
  suspended: false,
  enrollment: { activation: null, userKey: null, responseHeaders: {} },
})

mock.module("#lib/server/device-caller.ts", () => ({
  requireDeviceCaller: async () => {
    if (state.caller === "signed_out") throw new ApiError(401, "Authentication required")
    if (state.caller === "refused") return { kind: "respond", response: new Response("{}", { status: 403 }) }
    return state.caller === "home" ? callerFor(HOME_TENANT, HOME_USER) : callerFor(FOREIGN_TENANT, FOREIGN_USER)
  },
}))

mock.module("#lib/server/device-audit-ingest.ts", () => ({
  deviceAuditBoundCaller: async () => state.boundCaller,
  ingestDeviceAuditBatch: async () => {
    state.ingested += 1
    return { accepted: 1, duplicate: 0 }
  },
}))

mock.module("#lib/server/audit-detail-edition.ts", () => ({ recordsFullAuditDetail: async () => true }))
mock.module("#lib/server/server-logger.ts", () => ({ logger: { warn: () => {}, error: () => {}, info: () => {} } }))

const signalTx = (tenantScope: string) => {
  const inserted = { value: false }
  const chain = { from: () => chain, where: () => chain, orderBy: () => chain, limit: () => chain }
  return {
    insert: () => ({
      values: (values: Record<string, unknown>) => ({
        onConflictDoUpdate: async () => {
          state.ops.push({ kind: "insert", tenantScope, values })
          inserted.value = true
        },
      }),
    }),
    select: () => chain,
    delete: () => ({
      where: async () => {
        if (!inserted.value) state.ops.push({ kind: "delete", tenantScope })
      },
    }),
  }
}

mock.module("#db", () => ({
  withTenantDbTransaction: async (tenantId: string, callback: (tx: ReturnType<typeof signalTx>) => Promise<unknown>) =>
    callback(signalTx(tenantId)),
}))

const { POST } = await import("./+server")

const Fixture = z.object({ valid: z.array(z.object({ value: z.record(z.string(), z.unknown()) })).min(1) })
const VALID_BATCH = Fixture.parse(
  JSON.parse(
    readFileSync(
      join(import.meta.dir, "../../../../../../../platform-core/test/fixtures/device-api/audit-batch.json"),
      "utf8",
    ),
  ),
).valid[0]?.value as { deviceId: string; agentType: string; events: Array<{ sequence: number; event: Record<string, unknown> }> }
const FIRST_EVENT = VALID_BATCH.events[0]?.event ?? {}
const UNKNOWN_ACTION = { ...VALID_BATCH, events: [{ sequence: 0, event: { ...FIRST_EVENT, action: "teleported" } }] }

let key = 0

function post(body: unknown): Promise<Response> {
  key += 1
  return Promise.resolve(
    POST({
      request: new Request("http://localhost/api/v1/device/audit-events", {
        method: "POST",
        headers: {
          authorization: "Bearer agent-token",
          "content-type": "application/json",
          "idempotency-key": `compat${String(key).padStart(26, "0")}`,
          "x-ellmgate-client": "tui/1.3.0; api=1; rev=1",
        },
        body: JSON.stringify(body),
      }),
    } as never),
  )
}

describe("POST /api/v1/device/audit-events console update signal", () => {
  beforeEach(() => {
    useDedupeStore(createMemoryDedupeStore())
    state.caller = "home"
    state.ops = []
    state.ingested = 0
    state.boundCaller = null
  })

  it("records no signal for a device whose audit trail belongs to another account", async () => {
    state.boundCaller = "0".repeat(64)
    expect((await post(UNKNOWN_ACTION)).status).toBe(400)
    expect(state.ops).toEqual([])
    expect((await post(VALID_BATCH)).status).toBe(403)
    expect(state.ingested).toBe(0)
    expect(state.ops).toEqual([])
  })

  it("still refuses an audit batch with an unknown action, and records a console-update signal without its content", async () => {
    const response = await post(UNKNOWN_ACTION)
    expect(response.status).toBe(400)
    expect(state.ingested).toBe(0)
    expect(state.ops).toHaveLength(1)
    expect(state.ops[0]).toMatchObject({
      kind: "insert",
      tenantScope: HOME_TENANT,
      values: {
        tenantId: HOME_TENANT,
        userId: HOME_USER,
        source: "audit_batch",
        reason: "audit_content_unknown",
        agentType: "tui",
        clientVersion: "1.3.0",
      },
    })
    const stored = JSON.stringify(state.ops[0]?.values)
    expect(stored).not.toContain("teleported")
    expect(stored).not.toContain(VALID_BATCH.deviceId)
  })

  it("records the signal only under the caller's own tenant", async () => {
    state.caller = "foreign"
    expect((await post(UNKNOWN_ACTION)).status).toBe(400)
    expect(state.ops.map((op) => op.tenantScope)).toEqual([FOREIGN_TENANT])
    expect(state.ops[0]?.values).toMatchObject({ tenantId: FOREIGN_TENANT, userId: FOREIGN_USER })
  })

  it("clears the device's signal once a batch is accepted", async () => {
    const response = await post(VALID_BATCH)
    expect(response.status).toBe(202)
    expect(state.ingested).toBe(1)
    expect(state.ops).toEqual([{ kind: "delete", tenantScope: HOME_TENANT }])
  })

  it("records nothing for an unauthenticated or refused caller", async () => {
    state.caller = "signed_out"
    expect((await post(UNKNOWN_ACTION)).status).toBe(401)
    state.caller = "refused"
    expect((await post(UNKNOWN_ACTION)).status).toBe(403)
    expect(state.ops).toEqual([])
  })

  it("records nothing for a batch that is malformed rather than newer", async () => {
    const malformed = { ...VALID_BATCH, events: [{ sequence: 0, event: { ...FIRST_EVENT, timestamp: "yesterday" } }] }
    expect((await post(malformed)).status).toBe(400)
    expect(state.ops).toEqual([])
  })
})
