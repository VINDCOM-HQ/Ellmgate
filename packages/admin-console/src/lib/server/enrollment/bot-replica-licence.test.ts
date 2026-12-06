import { beforeEach, describe, expect, mock, test } from "bun:test"

const TENANT_ID = "11111111-1111-4111-8111-111111111111"
const TOKEN_ID = "22222222-2222-4222-8222-222222222222"
const BOT_HOST_ID = "33333333-3333-4333-8333-333333333333"
const ACTIVATION_ID = "44444444-4444-4444-8444-444444444444"
const NOW = new Date("2026-11-28T00:00:00.000Z")

const state = {
  botHostsAccess: "needs_enterprise" as string,
  attachCalls: 0,
  counterUpdates: 0,
  auditRows: 0,
}

type Chain = {
  from: () => Chain
  where: () => Chain
  for: () => Chain
  limit: () => Promise<unknown>
  then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => Promise<unknown>
}

function chain(result: unknown): Chain {
  const settled = (): Promise<unknown> => Promise.resolve(result)
  const link: Chain = {
    from: () => link,
    where: () => link,
    for: () => link,
    limit: settled,
    then: (resolve, reject) => settled().then(resolve, reject),
  }
  return link
}

function tokenRow() {
  return {
    id: TOKEN_ID,
    tenantId: TENANT_ID,
    tokenClass: "bot_replica",
    botHostId: BOT_HOST_ID,
    revoked: false,
    expiresAt: new Date(NOW.getTime() + 3_600_000),
    activationCount: 0,
    maxActivations: 1,
    hourlyCap: null,
    usageAlertedAt: null,
  }
}

function fakeTx() {
  const selects = [[tokenRow()], [{ value: 0 }]]
  let selectIndex = 0
  let insertIndex = 0
  return {
    select: () => chain(selects[selectIndex++] ?? []),
    insert: () => ({
      values: () => {
        const index = insertIndex++
        if (index > 0) state.auditRows += 1
        const inserted = [{ id: ACTIVATION_ID }]
        return { returning: async () => inserted, then: chain(inserted).then }
      },
    }),
    update: () => ({
      set: () => ({
        where: async () => {
          state.counterUpdates += 1
        },
      }),
    }),
  }
}

mock.module("#db", () => ({
  db: () => ({ transaction: async (run: (tx: unknown) => Promise<unknown>) => run(fakeTx()) }),
}))
mock.module("#lib/server/audit-signing.ts", () => ({ signAuditRow: async (row: unknown) => row }))
mock.module("#lib/server/license-features.ts", () => ({
  getEffectiveLicenseContext: async () => ({ licensed: state.botHostsAccess === "available" }),
  getFeatureAccess: () => state.botHostsAccess,
}))
mock.module("#lib/server/enterprise/loaders/bot-host.ts", () => ({
  loadBotHostConsole: async () => ({
    attachReplica: async () => {
      state.attachCalls += 1
    },
    replicaRefusal: () => null,
  }),
}))

const { activateEnrollment } = await import("./enrollment-repository")

function activate() {
  return activateEnrollment(
    {
      tenantId: TENANT_ID,
      tokenId: TOKEN_ID,
      deviceKeyPub: "replica-key",
      deviceKeyThumbprint: "replica-thumbprint",
      clientAddress: "127.0.0.1",
      reported: null,
      mak: null,
      now: NOW,
    },
    ACTIVATION_ID,
  )
}

describe("bot replica registration token activation", () => {
  beforeEach(() => {
    state.attachCalls = 0
    state.counterUpdates = 0
    state.auditRows = 0
  })

  test("refuses a bot host registration token as unknown without the botHosts licence and attaches no replica", async () => {
    state.botHostsAccess = "needs_enterprise"
    expect(await activate()).toEqual({ ok: false, reason: "unknown_token" })
    expect(state.attachCalls).toBe(0)
    expect(state.counterUpdates).toBe(0)
    expect(state.auditRows).toBe(0)
  })

  test("activates a bot host registration token and attaches the replica with the botHosts licence", async () => {
    state.botHostsAccess = "available"
    expect(await activate()).toEqual({ ok: true, activationId: ACTIVATION_ID, usageAlert: false })
    expect(state.attachCalls).toBe(1)
    expect(state.counterUpdates).toBe(1)
    expect(state.auditRows).toBe(1)
  })
})
