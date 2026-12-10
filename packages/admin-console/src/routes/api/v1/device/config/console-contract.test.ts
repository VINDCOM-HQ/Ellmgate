import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ConsoleContract } from "@vindcom/platform-core/device-api/console-contract"
import { ApiError } from "#lib/server/api-utils.ts"
import { SUPPORTED_ENGINE_CONTRACT } from "#lib/server/agent-update-status.ts"
import * as __actualBuilder from "#lib/server/agent-config/managed-config-builder.ts"

const HOME_TENANT = "a1000000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "f9000000-0000-4000-8000-000000000009"
const HOME_USER = "b1000000-0000-4000-8000-000000000001"
const FOREIGN_USER = "b9000000-0000-4000-8000-000000000009"
const ETAG = '"cfg-1"'

type SignalOp = { kind: "insert" | "delete"; tenantScope: string; values?: Record<string, unknown> }

const state: { caller: "home" | "foreign" | "signed_out"; ops: SignalOp[] } = { caller: "home", ops: [] }

const tenantOf = () => (state.caller === "foreign" ? FOREIGN_TENANT : HOME_TENANT)
const userOf = () => (state.caller === "foreign" ? FOREIGN_USER : HOME_USER)

mock.module("#lib/server/device-caller.ts", () => ({
  requireDeviceCaller: async () => {
    if (state.caller === "signed_out") throw new ApiError(401, "Authentication required")
    return {
      kind: "continue",
      auth: { tenantId: tenantOf(), userId: "idp-subject", roles: [] },
      user: { id: userOf() },
      suspended: false,
      enrollment: { activation: null, userKey: null, responseHeaders: {} },
    }
  },
}))

mock.module("#lib/server/agent-config/config-caller.ts", () => ({
  resolveConfigCaller: async () => ({
    tenant: { id: tenantOf() },
    user: { id: userOf(), idpUserId: "idp-subject" },
    matchedRoles: [],
    licenseCtx: {},
    agentsMd: null,
    auditRecording: null,
    etag: ETAG,
  }),
}))

mock.module("#lib/server/agent-config/managed-config-builder.ts", () => ({
  ...__actualBuilder,
  buildManagedConfig: async () => ({ body: { version: "cfg-1" }, etag: ETAG }),
}))

mock.module("#lib/server/config-signing-keys.ts", () => ({ signAgentConfigResponse: async () => "signature" }))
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

const { GET } = await import("./+server")

function get(contract: string | null, extra: Record<string, string> = {}): Promise<Response> {
  const url = "http://localhost/api/v1/device/config?hostname=laptop-1"
  return Promise.resolve(
    GET({
      request: new Request(url, {
        headers: {
          authorization: "Bearer agent-token",
          "x-ellmgate-client": "desktop/1.3.0; api=1; rev=1",
          ...(contract === null ? {} : { "x-ellmgate-config-contract": contract }),
          ...extra,
        },
      }),
      url: new URL(url),
    } as never),
  )
}

describe("GET /api/v1/device/config console contract", () => {
  beforeEach(() => {
    state.caller = "home"
    state.ops = []
  })

  it("advertises the console contract beside the signed config", async () => {
    const response = await get(String(SUPPORTED_ENGINE_CONTRACT))
    expect(response.status).toBe(200)
    expect(response.headers.get(ConsoleContract.HEADER)).toBe(String(ConsoleContract.CURRENT))
  })

  it("serves the current config to a client that asks for a newer contract, and records a console-update signal", async () => {
    const response = await get(String(SUPPORTED_ENGINE_CONTRACT + 1))
    expect(response.status).toBe(200)
    expect(state.ops).toEqual([
      {
        kind: "insert",
        tenantScope: HOME_TENANT,
        values: expect.objectContaining({
          tenantId: HOME_TENANT,
          userId: HOME_USER,
          source: "config_request",
          reason: "config_contract_newer",
          agentType: "desktop",
          clientVersion: "1.3.0",
        }),
      },
    ])
    expect(JSON.stringify(state.ops[0]?.values)).not.toContain("laptop-1")
  })

  it("records the signal only under the caller's tenant", async () => {
    state.caller = "foreign"
    await get(String(SUPPORTED_ENGINE_CONTRACT + 1))
    expect(state.ops.map((op) => op.tenantScope)).toEqual([FOREIGN_TENANT])
  })

  it.each([[String(SUPPORTED_ENGINE_CONTRACT)], ["0"], [null]])(
    "serves an older or current client (contract %p) and clears its signal",
    async (contract) => {
      const response = await get(contract)
      expect(response.status).toBe(200)
      expect(state.ops).toEqual([{ kind: "delete", tenantScope: HOME_TENANT }])
    },
  )

  it("also notes the contract on a 304", async () => {
    const response = await get(String(SUPPORTED_ENGINE_CONTRACT + 1), { "if-none-match": ETAG })
    expect(response.status).toBe(304)
    expect(state.ops.map((op) => op.kind)).toEqual(["insert"])
  })

  it("records nothing for an unauthenticated caller", async () => {
    state.caller = "signed_out"
    expect((await get(String(SUPPORTED_ENGINE_CONTRACT + 1))).status).toBe(401)
    expect(state.ops).toEqual([])
  })
})
