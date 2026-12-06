import { beforeEach, describe, expect, mock, test } from "bun:test"

type Row = {
  agentSessionAssuranceIssuers: unknown
  agentSessionAssurancePinned: boolean
  agentSessionAssurancePinnedIssuer: string | null
}
let rows: Row[] = []
let updates: Array<Record<string, unknown>> = []
let lockedReads = 0
let systemAudits: Array<Record<string, unknown>> = []
let pendingAudits: Array<Record<string, unknown>> = []

function selectChain(locking: boolean) {
  return {
    from: () => ({
      where: () => ({
        limit: async () => rows,
        for: (strength: string) => {
          if (locking && strength === "update") lockedReads += 1
          return Promise.resolve(rows)
        },
      }),
    }),
  }
}

function updateChain() {
  return {
    set: (values: Record<string, unknown>) => ({
      where: async () => {
        updates.push(values)
        if (rows[0]) rows[0] = { ...rows[0], ...(values as Partial<Row>) }
      },
    }),
  }
}

mock.module("#db", () => ({
  db: () => ({
    select: () => selectChain(false),
    update: () => updateChain(),
    transaction: async <T>(work: (tx: unknown) => Promise<T>) =>
      work({ select: () => selectChain(true), update: () => updateChain() }),
  }),
}))
mock.module("#lib/server/audit.ts", () => ({
  auditLogSessionAssuranceChange: async (event: Record<string, unknown>) => {
    systemAudits.push(event)
  },
  auditLogSessionAssurancePending: async (event: Record<string, unknown>) => {
    pendingAudits.push(event)
  },
}))

const { AgentSessionAssurance } = await import("./agent-session-assurance")

const IDP = "https://idp.example.com"
const OTHER_IDP = "https://other-idp.example.com"
const CONSOLE = "https://console.example.com"

function token(payload: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url")
  return `Bearer ${encode({ alg: "RS256" })}.${encode(payload)}.signature`
}

type Entry = { level: string; pending?: unknown; observedAt?: number }

function entries(map: Record<string, Entry>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(map).map(([issuer, entry]) => [issuer, { pending: null, observedAt: 1_800_000_000_000, ...entry }]),
  )
}

function row(overrides: Partial<Row> = {}): Row {
  return {
    agentSessionAssuranceIssuers: entries({ [IDP]: { level: "idp_auth_time" } }),
    agentSessionAssurancePinned: false,
    agentSessionAssurancePinnedIssuer: null,
    ...overrides,
  }
}

function stored(issuer: string): Record<string, unknown> | undefined {
  const map = rows[0]?.agentSessionAssuranceIssuers as Record<string, Record<string, unknown>> | undefined
  return map?.[issuer]
}

const now = () => Math.floor(Date.now() / 1000)

function observing(subject: string, interactive: boolean, claims: Record<string, unknown> = {}) {
  return AgentSessionAssurance.context(token({ sub: subject, iat: now(), ...claims }), interactive, Date.now())
}

describe("agent session assurance store", () => {
  beforeEach(() => {
    rows = [row()]
    updates = []
    lockedReads = 0
    systemAudits = []
    pendingAudits = []
  })

  test("observes the assurance a bearer offers and ignores what it cannot judge", () => {
    expect(AgentSessionAssurance.observe(token({ auth_time: 1_800_000_000 }))).toBe("idp_auth_time")
    expect(AgentSessionAssurance.observe(token({ sub: "u" }))).toBe("engine_tracked")
    expect(AgentSessionAssurance.observe("Bearer opaque")).toBeNull()
    expect(AgentSessionAssurance.observe(null)).toBeNull()
  })

  test("names the issuer a bearer was signed by, with the console's own issuer kept apart as local", () => {
    expect(AgentSessionAssurance.issuerOf(token({ iss: IDP }), CONSOLE)).toBe(IDP)
    expect(AgentSessionAssurance.issuerOf(token({ iss: CONSOLE }), CONSOLE)).toBe(AgentSessionAssurance.LOCAL_ISSUER)
    expect(AgentSessionAssurance.issuerOf(token({ sub: "u" }), CONSOLE)).toBeNull()
    expect(AgentSessionAssurance.issuerOf(token({ iss: "x".repeat(600) }), CONSOLE)).toBeNull()
    expect(AgentSessionAssurance.issuerOf(token({ iss: AgentSessionAssurance.LOCAL_ISSUER }), CONSOLE)).toBeNull()
    expect(AgentSessionAssurance.issuerOf("Bearer opaque", CONSOLE)).toBeNull()
  })

  test("treats a sign-in as interactive only with the engine's marker and a freshly issued token", () => {
    const fresh = token({ sub: "u", iat: now() })
    expect(AgentSessionAssurance.context(fresh, true, Date.now()).interactive).toBe(true)
    expect(AgentSessionAssurance.context(fresh, false, Date.now()).interactive).toBe(false)
    expect(AgentSessionAssurance.context(token({ sub: "u", iat: now() - 3600 }), true, Date.now()).interactive).toBe(
      false,
    )
    expect(AgentSessionAssurance.context("Bearer opaque", true, Date.now()).interactive).toBe(false)
  })

  test("records each observation under the issuer that signed the bearer", async () => {
    rows = [row({ agentSessionAssuranceIssuers: {} })]
    await AgentSessionAssurance.recordObservation(
      "tenant",
      AgentSessionAssurance.LOCAL_ISSUER,
      "idp_auth_time",
      observing("u", false, { auth_time: now() }),
    )
    await AgentSessionAssurance.recordObservation("tenant", IDP, "engine_tracked", observing("u", false))
    expect(stored(AgentSessionAssurance.LOCAL_ISSUER)?.level).toBe("idp_auth_time")
    expect(stored(IDP)?.level).toBe("engine_tracked")
    expect(systemAudits).toEqual([
      { tenantId: "tenant", issuer: "local", from: "unknown", to: "idp_auth_time", cause: "observed" },
      { tenantId: "tenant", issuer: IDP, from: "unknown", to: "engine_tracked", cause: "observed" },
    ])
    expect(lockedReads).toBe(2)
  })

  test("a local issuer sign-in never makes the identity provider require auth_time", async () => {
    rows = [row({ agentSessionAssuranceIssuers: {} })]
    await AgentSessionAssurance.recordObservation(
      "tenant",
      AgentSessionAssurance.LOCAL_ISSUER,
      "idp_auth_time",
      observing("u", false, { auth_time: now() }),
    )
    expect(await AgentSessionAssurance.readDeployment(IDP)).toEqual({ assurance: "unknown", requireAuthTime: false })
    await AgentSessionAssurance.recordObservation("tenant", IDP, "engine_tracked", observing("u", true))
    expect(await AgentSessionAssurance.readDeployment(IDP)).toEqual({
      assurance: "engine_tracked",
      requireAuthTime: false,
    })
    expect(await AgentSessionAssurance.readForAgents("tenant", IDP, IDP)).toBe("engine_tracked")
    expect(pendingAudits).toHaveLength(0)
  })

  test("interactive observations without auth_time never downgrade; they raise one audited alert", async () => {
    for (const subject of ["a", "b", "c", "d"]) {
      await AgentSessionAssurance.recordObservation("tenant", IDP, "engine_tracked", observing(subject, true))
    }
    expect(stored(IDP)?.level).toBe("idp_auth_time")
    expect(systemAudits).toHaveLength(0)
    expect(pendingAudits).toEqual([{ tenantId: "tenant", issuer: IDP, level: "idp_auth_time", pinned: false }])
    expect(await AgentSessionAssurance.status("tenant", IDP)).toMatchObject({
      level: "idp_auth_time",
      observed: true,
      pendingDowngrade: { observations: 4 },
    })
  })

  test("a new or changed identity provider issuer starts unknown", async () => {
    expect(await AgentSessionAssurance.status("tenant", OTHER_IDP)).toEqual({
      level: "unknown",
      observed: false,
      pinned: false,
      pendingDowngrade: null,
    })
    expect(await AgentSessionAssurance.readDeployment(OTHER_IDP)).toEqual({
      assurance: "unknown",
      requireAuthTime: false,
    })
    expect(await AgentSessionAssurance.readForAgents("tenant", OTHER_IDP, OTHER_IDP)).toBe("unknown")
  })

  test("tells agents the level of their own issuer; console-issued tokens always carry auth_time", async () => {
    rows = [row({ agentSessionAssuranceIssuers: entries({ [IDP]: { level: "engine_tracked" } }) })]
    expect(await AgentSessionAssurance.readForAgents("tenant", AgentSessionAssurance.LOCAL_ISSUER, IDP)).toBe(
      "idp_auth_time",
    )
    expect(await AgentSessionAssurance.readForAgents("tenant", IDP, IDP)).toBe("engine_tracked")
    expect(await AgentSessionAssurance.readForAgents("tenant", null, IDP)).toBe("unknown")
    rows = []
    expect(await AgentSessionAssurance.readForAgents("tenant", IDP, IDP)).toBe("unknown")
  })

  test("the gateway requires auth_time from the current identity provider when it sends it or is pinned", async () => {
    expect(await AgentSessionAssurance.readDeployment(IDP)).toEqual({
      assurance: "idp_auth_time",
      requireAuthTime: true,
    })
    expect(await AgentSessionAssurance.readDeployment(null)).toEqual({ assurance: "unknown", requireAuthTime: false })
    rows = [
      row({
        agentSessionAssuranceIssuers: entries({ [IDP]: { level: "engine_tracked" } }),
        agentSessionAssurancePinned: true,
        agentSessionAssurancePinnedIssuer: IDP,
      }),
    ]
    expect(await AgentSessionAssurance.readDeployment(IDP)).toEqual({
      assurance: "engine_tracked",
      requireAuthTime: true,
    })
    expect(await AgentSessionAssurance.readForAgents("tenant", IDP, IDP)).toBe("idp_auth_time")
    rows = []
    expect(await AgentSessionAssurance.readDeployment(IDP)).toEqual({ assurance: "unknown", requireAuthTime: false })
  })

  test("a pin follows the issuer it was set for, and a pin kept from before applies to the current issuer", async () => {
    rows = [row({ agentSessionAssurancePinned: true, agentSessionAssurancePinnedIssuer: IDP })]
    expect((await AgentSessionAssurance.status("tenant", OTHER_IDP)).pinned).toBe(false)
    expect((await AgentSessionAssurance.readDeployment(OTHER_IDP)).requireAuthTime).toBe(false)
    rows = [row({ agentSessionAssurancePinned: true, agentSessionAssurancePinnedIssuer: null })]
    expect((await AgentSessionAssurance.status("tenant", IDP)).pinned).toBe(true)
    expect((await AgentSessionAssurance.readDeployment(IDP)).requireAuthTime).toBe(true)
  })

  test("an administrator confirms a pending downgrade unless strict mode is on, inside a locked transaction", async () => {
    const pending = { level: "idp_auth_time", pending: { subjects: ["x"], firstAt: Date.now() } }
    rows = [
      row({
        agentSessionAssuranceIssuers: entries({ [IDP]: pending }),
        agentSessionAssurancePinned: true,
        agentSessionAssurancePinnedIssuer: IDP,
      }),
    ]
    expect(await AgentSessionAssurance.confirmDowngrade("tenant", IDP)).toBe("pinned")
    rows = [row({ agentSessionAssuranceIssuers: entries({ [IDP]: pending }) })]
    expect(await AgentSessionAssurance.confirmDowngrade("tenant", IDP)).toEqual({
      issuer: IDP,
      from: "idp_auth_time",
      to: "engine_tracked",
      cause: "administrator",
    })
    expect(stored(IDP)?.level).toBe("engine_tracked")
    expect(await AgentSessionAssurance.confirmDowngrade("tenant", IDP)).toBe("nothing_pending")
    expect(await AgentSessionAssurance.confirmDowngrade("tenant", null)).toBe("nothing_pending")
    expect(lockedReads).toBe(3)
  })

  test("strict mode is set for the current issuer: refused when it was seen without auth_time", async () => {
    rows = [row({ agentSessionAssuranceIssuers: entries({ [IDP]: { level: "engine_tracked" } }) })]
    expect(await AgentSessionAssurance.setPinned("tenant", IDP, true, true)).toBe("not_idp_auth_time")
    rows = [row()]
    expect(await AgentSessionAssurance.setPinned("tenant", IDP, true, false)).toEqual({
      issuer: IDP,
      from: false,
      to: true,
      unobserved: false,
    })
    expect(rows[0]?.agentSessionAssurancePinned).toBe(true)
    expect(rows[0]?.agentSessionAssurancePinnedIssuer).toBe(IDP)
    expect(await AgentSessionAssurance.setPinned("tenant", IDP, true, false)).toBe("unchanged")
    expect(await AgentSessionAssurance.setPinned("tenant", IDP, false, false)).toEqual({
      issuer: IDP,
      from: true,
      to: false,
      unobserved: false,
    })
    expect(rows[0]?.agentSessionAssurancePinnedIssuer).toBeNull()
  })

  test("strict mode for an issuer nobody has signed in through needs the acknowledgement", async () => {
    expect(await AgentSessionAssurance.setPinned("tenant", OTHER_IDP, true, false)).toBe("idp_auth_time_unobserved")
    expect(rows[0]?.agentSessionAssurancePinned).toBe(false)
    expect(await AgentSessionAssurance.setPinned("tenant", OTHER_IDP, true, true)).toEqual({
      issuer: OTHER_IDP,
      from: false,
      to: true,
      unobserved: true,
    })
    expect((await AgentSessionAssurance.readDeployment(OTHER_IDP)).requireAuthTime).toBe(true)
  })

  test("strict mode needs a configured identity provider, but turning it off always works", async () => {
    expect(await AgentSessionAssurance.setPinned("tenant", null, true, true)).toBe("identity_provider_required")
    rows = [row({ agentSessionAssurancePinned: true, agentSessionAssurancePinnedIssuer: IDP })]
    expect(await AgentSessionAssurance.setPinned("tenant", null, false, false)).toEqual({
      issuer: IDP,
      from: true,
      to: false,
      unobserved: false,
    })
    expect(rows[0]?.agentSessionAssurancePinned).toBe(false)
  })

  test("keeps a bounded number of issuers, dropping the longest unobserved", async () => {
    const many = Object.fromEntries(
      Array.from({ length: AgentSessionAssurance.MAX_ISSUERS }, (_, index) => [
        `https://idp-${index}.example.com`,
        { level: "idp_auth_time", pending: null, observedAt: 1_000 + index },
      ]),
    )
    rows = [row({ agentSessionAssuranceIssuers: many })]
    await AgentSessionAssurance.recordObservation("tenant", IDP, "idp_auth_time", observing("u", false))
    const kept = Object.keys(rows[0]?.agentSessionAssuranceIssuers as Record<string, unknown>)
    expect(kept).toHaveLength(AgentSessionAssurance.MAX_ISSUERS)
    expect(kept).toContain(IDP)
    expect(kept).not.toContain("https://idp-0.example.com")
  })

  test("ignores malformed stored entries", async () => {
    rows = [row({ agentSessionAssuranceIssuers: { [IDP]: { level: "trusted" }, other: "nope" } })]
    expect(await AgentSessionAssurance.status("tenant", IDP)).toMatchObject({ level: "unknown", observed: false })
    rows = [
      row({ agentSessionAssuranceIssuers: entries({ [IDP]: { level: "idp_auth_time", pending: { subjects: "x" } } }) }),
    ]
    expect((await AgentSessionAssurance.status("tenant", IDP)).pendingDowngrade).toBeNull()
  })
})
