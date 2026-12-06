import { describe, it, expect, mock, beforeEach, afterAll } from "bun:test"

const USER_TABLE = { table: "user", id: "user.id" }
const IDP_TABLE = { table: "identity_provider", singleton: "identity_provider.singleton" }
const TENANT_TABLE = {
  table: "tenant",
  id: "tenant.id",
  idpDirectoryId: "tenant.idp_directory_id",
  idpType: "tenant.idp_type",
}

let users: unknown[] = []
let identityProviders: unknown[] = []
let nonLocalTenants: unknown[] = []
let failing: string | null = null
const errors: string[] = []
const infos: string[] = []
let presetToken: string | undefined

function rowsFor(table: unknown): unknown[] {
  if (table === USER_TABLE) return users
  if (table === IDP_TABLE) return identityProviders
  if (table === TENANT_TABLE) return nonLocalTenants
  throw new Error("unexpected table")
}

function query(table: { table: string }) {
  const result = async () => {
    if (failing === table.table) throw new Error("database unavailable")
    return rowsFor(table)
  }
  return {
    where: () => ({ limit: result }),
    limit: result,
  }
}

mock.module("#db", () => ({
  db: () => ({ select: () => ({ from: (table: { table: string }) => query(table) }) }),
}))

mock.module("#schema", () => ({
  userTable: USER_TABLE,
  identityProviderTable: IDP_TABLE,
  tenantTable: TENANT_TABLE,
}))

mock.module("#lib/server/server-logger.ts", () => ({
  logger: {
    error: (message: string) => errors.push(message),
    warn: () => undefined,
    info: (message: string) => infos.push(message),
  },
}))

mock.module("#runtime-env", () => ({
  env: () => ({ ADMIN_SETUP_TOKEN: presetToken }),
}))

const { firstRunSetupOpen, setupCompletedFor, prepareFirstRunSetupCode, FIRST_RUN_SETUP_UNAVAILABLE } = await import(
  "./first-run-setup"
)
const { FirstRunSetupCode } = await import("./first-run-setup-code")

describe("firstRunSetupOpen (fresh database check)", () => {
  beforeEach(() => {
    users = []
    identityProviders = []
    nonLocalTenants = []
    failing = null
    errors.length = 0
  })

  it("is open on a never-initialised deployment", async () => {
    expect(await firstRunSetupOpen()).toBe(true)
  })

  it("is closed once any user exists, whatever the sign-in source", async () => {
    users = [{ id: "u" }]
    expect(await firstRunSetupOpen()).toBe(false)
  })

  it("is closed while any identity provider row exists, enabled or disabled, licensed or not", async () => {
    identityProviders = [{ singleton: true }]
    expect(await firstRunSetupOpen()).toBe(false)
  })

  it("is closed for a deployment first provisioned through single sign-on even after its users and identity provider are gone", async () => {
    nonLocalTenants = [{ id: "t" }]
    expect(await firstRunSetupOpen()).toBe(false)
  })

  for (const table of ["user", "identity_provider", "tenant"]) {
    it(`is closed when the ${table} lookup fails`, async () => {
      failing = table
      expect(await firstRunSetupOpen()).toBe(false)
      expect(errors).toHaveLength(1)
    })
  }

  it("answers a generic refusal that does not reveal single sign-on", () => {
    expect(FIRST_RUN_SETUP_UNAVAILABLE).toBe("Setup is not available.")
  })
})

describe("setupCompletedFor (layout flag)", () => {
  beforeEach(() => {
    users = []
    identityProviders = []
    nonLocalTenants = []
    failing = null
  })

  it("is incomplete only while the deployment has never been initialised", async () => {
    expect(await setupCompletedFor(false)).toBe(false)
    identityProviders = [{ singleton: true }]
    expect(await setupCompletedFor(false)).toBe(true)
  })

  it("is complete for a signed-in visitor without querying", async () => {
    failing = "user"
    expect(await setupCompletedFor(true)).toBe(true)
  })

  it("is complete when the check fails, so nobody is bounced to /setup", async () => {
    failing = "tenant"
    expect(await setupCompletedFor(false)).toBe(true)
  })
})

describe("prepareFirstRunSetupCode (boot)", () => {
  beforeEach(() => {
    users = []
    identityProviders = []
    nonLocalTenants = []
    failing = null
    infos.length = 0
    presetToken = undefined
  })

  it("prints one setup code line through the server logger while setup is open", async () => {
    await prepareFirstRunSetupCode()
    expect(infos).toHaveLength(1)
    expect(infos[0]).toMatch(/^First-run setup code: [0-9A-Z]{4}(?:-[0-9A-Z]{4})+ Enter it at \/setup\./)
    expect(FirstRunSetupCode.active()).toBe(true)
  })

  it("issues a fresh code on every boot", async () => {
    await prepareFirstRunSetupCode()
    await prepareFirstRunSetupCode()
    expect(infos).toHaveLength(2)
    expect(infos[0]).not.toBe(infos[1])
  })

  it("issues no code once the deployment is initialised", async () => {
    users = [{ id: "u" }]
    await prepareFirstRunSetupCode()
    expect(infos).toEqual([])
    expect(FirstRunSetupCode.active()).toBe(false)
  })

  it("uses ADMIN_SETUP_TOKEN without printing it", async () => {
    presetToken = "an-operator-preset-setup-token-of-40-chars"
    await prepareFirstRunSetupCode()
    expect(infos.join(" ")).not.toContain(presetToken)
    expect(FirstRunSetupCode.matches(presetToken)).toBe(true)
  })
})

afterAll(() => {
  mock.restore()
})
