import { describe, expect, it, mock, beforeEach } from "bun:test"

const WINNER_ID = "a2000000-0000-4000-8000-000000000001"

const state: {
  selects: Array<Array<Record<string, unknown>>>
  insertReturns: Array<{ id: string }>
  updates: Array<Record<string, unknown>>
  inserts: number
  insertValues: Array<Record<string, unknown>>
  events: string[]
} = { selects: [], insertReturns: [], updates: [], inserts: 0, insertValues: [], events: [] }

function chain(rows: () => unknown[]) {
  const node: Record<string, unknown> = {
    then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) =>
      Promise.resolve(rows()).then(resolve, reject),
  }
  for (const method of ["from", "where", "limit", "returning", "onConflictDoNothing", "values"]) {
    node[method] = () => node
  }
  return node
}

function executor(scope: string) {
  return {
    select: () => {
      state.events.push(`${scope}:select`)
      return chain(() => state.selects.shift() ?? [])
    },
    insert: () => {
      state.inserts += 1
      state.events.push(`${scope}:insert`)
      const node = chain(() => state.insertReturns)
      return {
        ...node,
        values: (values: Record<string, unknown>) => {
          state.insertValues.push(values)
          return node
        },
      }
    },
    update: () => ({
      set: (values: Record<string, unknown>) => {
        state.updates.push(values)
        state.events.push(`${scope}:update`)
        return chain(() => [])
      },
    }),
    execute: async () => {
      state.events.push(`${scope}:lock`)
      return []
    },
  }
}

mock.module("#db", () => ({
  db: () => ({
    ...executor("db"),
    transaction: async <T>(run: (tx: ReturnType<typeof executor>) => Promise<T>) => run(executor("tx")),
  }),
}))

const { staleRegistrationFilter, upsertAgentRegistration } = await import("./agent-registration")
const { generateDeviceCredential, hashDeviceSecret } = await import("./device-credential")
const { PgDialect } = await import("drizzle-orm/pg-core")

const input = {
  tenantId: "t0000000-0000-4000-8000-000000000001",
  userId: "u0000000-0000-4000-8000-000000000001",
  hostname: "laptop",
  rawHostname: "laptop",
  agentVersion: "1.0.0",
  agentType: "tui",
  clientId: null,
  sessionCount: 0,
  uptimeSeconds: 5,
  machineUpn: undefined,
  upnMismatch: false,
  now: new Date("2026-10-06T00:00:00Z"),
}

describe("upsertAgentRegistration", () => {
  beforeEach(() => {
    state.selects = []
    state.insertReturns = []
    state.updates = []
    state.inserts = 0
    state.insertValues = []
    state.events = []
  })

  it("enrols a new device and returns a one-time credential stored only as a hash", async () => {
    state.selects = [[]]
    state.insertReturns = [{ id: "new-id" }]
    const outcome = await upsertAgentRegistration(input)
    expect(outcome.agentId).toBe("new-id")
    expect(outcome.revokedAt).toBeNull()
    expect(outcome.device?.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(outcome.device?.secret).toMatch(/^[A-Za-z0-9_-]{43}$/)
    expect(state.inserts).toBe(1)
  })

  it("serialises a first enrolment behind a per-user lock so concurrent heartbeats cannot mint duplicate devices", async () => {
    state.selects = [[]]
    state.insertReturns = [{ id: "new-id" }]
    await upsertAgentRegistration(input)
    expect(state.events).toEqual(["tx:lock", "tx:select", "tx:insert"])
  })

  it("adopts a legacy hostname row that has no device credential yet", async () => {
    state.selects = [[{ id: WINNER_ID, machineUpn: "upn", revokedAt: null, deviceId: null, agentType: "tui" }]]
    const outcome = await upsertAgentRegistration({ ...input, rawHostname: "ciphertext==" })
    expect(outcome.agentId).toBe(WINNER_ID)
    expect(outcome.device).not.toBeNull()
    expect(state.inserts).toBe(0)
    expect(state.updates[0]).toMatchObject({ hostname: "laptop", machineUpn: "upn", deviceId: outcome.device?.id })
    expect(state.updates[0]?.deviceSecretHash).toBe(hashDeviceSecret(outcome.device!.secret))
  })

  it("refuses to enrol again on a hostname whose registration was revoked", async () => {
    const revokedAt = new Date("2026-10-01T00:00:00Z")
    state.selects = [[{ id: WINNER_ID, machineUpn: null, revokedAt, deviceId: "d", agentType: "desktop" }]]
    expect(await upsertAgentRegistration(input)).toEqual({ agentId: WINNER_ID, revokedAt, device: null })
    expect(state.inserts).toBe(0)
    expect(state.updates).toEqual([{ lastHeartbeatAt: input.now }])
  })

  it("refreshes the device's row by device id and only updates a changed hostname", async () => {
    const credential = generateDeviceCredential()
    state.selects = [
      [
        {
          id: WINNER_ID,
          userId: input.userId,
          machineUpn: null,
          revokedAt: null,
          deviceSecretHash: hashDeviceSecret(credential.secret),
        },
      ],
    ]
    const outcome = await upsertAgentRegistration({ ...input, hostname: "renamed-laptop", credential })
    expect(outcome).toEqual({ agentId: WINNER_ID, revokedAt: null, device: null })
    expect(state.inserts).toBe(0)
    expect(state.updates[0]).toMatchObject({ hostname: "renamed-laptop", agentType: "tui" })
    expect(state.updates[0]).not.toHaveProperty("deviceId")
  })

  it("keeps a revoked device blocked even after a hostname change", async () => {
    const credential = generateDeviceCredential()
    const revokedAt = new Date("2026-10-01T00:00:00Z")
    state.selects = [
      [
        {
          id: WINNER_ID,
          userId: input.userId,
          machineUpn: null,
          revokedAt,
          deviceSecretHash: hashDeviceSecret(credential.secret),
        },
      ],
    ]
    const outcome = await upsertAgentRegistration({ ...input, hostname: "new-name", credential })
    expect(outcome).toEqual({ agentId: WINNER_ID, revokedAt, device: null })
    expect(state.updates).toEqual([{ lastHeartbeatAt: input.now }])
  })

  it("rejects a known device id presented with the wrong secret", async () => {
    const credential = generateDeviceCredential()
    state.selects = [
      [
        {
          id: WINNER_ID,
          userId: input.userId,
          machineUpn: null,
          revokedAt: null,
          deviceSecretHash: hashDeviceSecret("other"),
        },
      ],
    ]
    await expect(upsertAgentRegistration({ ...input, credential })).rejects.toMatchObject({
      status: 403,
      code: "device_credential_invalid",
    })
    expect(state.updates).toHaveLength(0)
  })

  it("never lets one user ride another user's device id, and enrols the caller separately", async () => {
    const credential = generateDeviceCredential()
    state.selects = [
      [
        {
          id: WINNER_ID,
          userId: "someone-else",
          machineUpn: null,
          revokedAt: null,
          deviceSecretHash: hashDeviceSecret(credential.secret),
        },
      ],
      [],
    ]
    state.insertReturns = [{ id: "caller-row" }]
    const outcome = await upsertAgentRegistration({ ...input, credential })
    expect(outcome.agentId).toBe("caller-row")
    expect(outcome.device?.id).not.toBe(credential.id)
  })

  it("re-enrols an unknown device id, for example after an administrator purge", async () => {
    state.selects = [[], []]
    state.insertReturns = [{ id: "fresh" }]
    const outcome = await upsertAgentRegistration({ ...input, credential: generateDeviceCredential() })
    expect(outcome.agentId).toBe("fresh")
    expect(outcome.device).not.toBeNull()
  })
})

describe("upsertAgentRegistration with device enrolments", () => {
  const A1 = "e1000000-0000-4000-8000-0000000000a1"
  const A2 = "e1000000-0000-4000-8000-0000000000a2"
  const REVOKED_ID = "a2000000-0000-4000-8000-0000000000ff"
  const revokedAt = new Date("2026-10-01T00:00:00Z")

  function hostRow(overrides: Record<string, unknown>) {
    return { id: REVOKED_ID, machineUpn: null, revokedAt: null, deviceId: "d", agentType: "tui", ...overrides }
  }

  beforeEach(() => {
    state.selects = []
    state.insertReturns = []
    state.updates = []
    state.inserts = 0
    state.insertValues = []
    state.events = []
  })

  it("lets another active enrolment of the same user and host through, on a registration of its own", async () => {
    state.selects = [[hostRow({ revokedAt, enrollmentActivationId: A1 })]]
    state.insertReturns = [{ id: "a2-row" }]
    const outcome = await upsertAgentRegistration({ ...input, activationId: A2 })
    expect(outcome.agentId).toBe("a2-row")
    expect(outcome.revokedAt).toBeNull()
    expect(outcome.device).not.toBeNull()
    expect(state.insertValues[0]).toMatchObject({ enrollmentActivationId: A2 })
  })

  it("keeps refusing the revoked enrolment itself", async () => {
    state.selects = [[hostRow({ revokedAt, enrollmentActivationId: A1 })]]
    expect(await upsertAgentRegistration({ ...input, activationId: A1 })).toEqual({
      agentId: REVOKED_ID,
      revokedAt,
      device: null,
    })
    expect(state.inserts).toBe(0)
  })

  it("keeps refusing a device that drops its enrolment after one of its activations was revoked", async () => {
    state.selects = [[hostRow({ revokedAt, enrollmentActivationId: A1 })]]
    expect(await upsertAgentRegistration({ ...input, activationId: null })).toEqual({
      agentId: REVOKED_ID,
      revokedAt,
      device: null,
    })
    expect(state.inserts).toBe(0)
  })

  it("keeps a registration an administrator revoked before it was bound to any enrolment blocking the whole host", async () => {
    state.selects = [[hostRow({ revokedAt, enrollmentActivationId: null })]]
    expect(await upsertAgentRegistration({ ...input, activationId: A2 })).toEqual({
      agentId: REVOKED_ID,
      revokedAt,
      device: null,
    })
    expect(state.inserts).toBe(0)
  })

  it("never takes over the registration of another enrolment on the same host", async () => {
    state.selects = [[hostRow({ enrollmentActivationId: A1 })]]
    state.insertReturns = [{ id: "a2-row" }]
    const outcome = await upsertAgentRegistration({ ...input, activationId: A2 })
    expect(outcome.agentId).toBe("a2-row")
    expect(state.updates).toEqual([])
  })

  it("reuses the registration already bound to the same enrolment", async () => {
    state.selects = [[hostRow({ enrollmentActivationId: A1 }), hostRow({ id: WINNER_ID, enrollmentActivationId: A2 })]]
    const outcome = await upsertAgentRegistration({ ...input, activationId: A2 })
    expect(outcome.agentId).toBe(WINNER_ID)
    expect(state.inserts).toBe(0)
  })

  it("lets an unenrolled client adopt only a registration no enrolment owns", async () => {
    state.selects = [[hostRow({ enrollmentActivationId: A1 })]]
    state.insertReturns = [{ id: "plain-row" }]
    const outcome = await upsertAgentRegistration({ ...input, activationId: null })
    expect(outcome.agentId).toBe("plain-row")
    expect(state.updates).toEqual([])
  })

  it("does not refuse a device credential of a revoked enrolment when the caller proves another active one", async () => {
    const credential = generateDeviceCredential()
    state.selects = [
      [
        {
          id: REVOKED_ID,
          userId: input.userId,
          machineUpn: null,
          revokedAt,
          deviceSecretHash: hashDeviceSecret(credential.secret),
          enrollmentActivationId: A1,
        },
      ],
      [hostRow({ revokedAt, enrollmentActivationId: A1 })],
    ]
    state.insertReturns = [{ id: "a2-row" }]
    const outcome = await upsertAgentRegistration({ ...input, credential, activationId: A2 })
    expect(outcome.agentId).toBe("a2-row")
    expect(outcome.revokedAt).toBeNull()
  })

  it("keeps refusing a device credential of a revoked enrolment presented with that enrolment or none", async () => {
    for (const activationId of [A1, null]) {
      const credential = generateDeviceCredential()
      state.updates = []
      state.selects = [
        [
          {
            id: REVOKED_ID,
            userId: input.userId,
            machineUpn: null,
            revokedAt,
            deviceSecretHash: hashDeviceSecret(credential.secret),
            enrollmentActivationId: A1,
          },
        ],
      ]
      expect(await upsertAgentRegistration({ ...input, credential, activationId })).toEqual({
        agentId: REVOKED_ID,
        revokedAt,
        device: null,
      })
    }
  })

  it("gives a credential bound to another enrolment its own registration instead of moving the binding", async () => {
    const credential = generateDeviceCredential()
    state.selects = [
      [
        {
          id: WINNER_ID,
          userId: input.userId,
          machineUpn: null,
          revokedAt: null,
          deviceSecretHash: hashDeviceSecret(credential.secret),
          enrollmentActivationId: A1,
        },
      ],
      [hostRow({ id: WINNER_ID, enrollmentActivationId: A1 })],
    ]
    state.insertReturns = [{ id: "a2-row" }]
    const outcome = await upsertAgentRegistration({ ...input, credential, activationId: A2 })
    expect(outcome.agentId).toBe("a2-row")
  })
})

describe("staleRegistrationFilter", () => {
  it("never auto-deletes a revoked registration or an integration", () => {
    const filter = staleRegistrationFilter(new Date("2026-10-04T00:00:00Z"))
    if (!filter) throw new Error("expected a filter")
    const query = new PgDialect().sqlToQuery(filter)
    expect(query.sql).toContain('"agent_registration"."revoked_at" is null')
    expect(query.sql).toContain('"agent_registration"."agent_type" <> $1')
    expect(query.sql).toContain('"agent_registration"."last_heartbeat_at" is null')
    expect(query.params[0]).toBe("integration")
  })
})
