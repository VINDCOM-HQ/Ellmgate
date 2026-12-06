import { beforeEach, describe, expect, mock, test } from "bun:test"

const REAL_HASH = "$argon2id$real"
const RIGHT = "right-password-value"
const EMAIL = "member@corp.example"
const USER_ID = "55550000-0000-4000-8000-000000000005"

type Row = { enabled: boolean; passwordHash: string | null }
type Stored = { passwordHash: string } | null

const state = {
  rows: [] as Row[],
  matchCalls: [] as Stored[],
  updates: [] as Record<string, unknown>[],
}

function userRow(row: Row) {
  return {
    id: USER_ID,
    tenantId: "11110000-0000-4000-8000-000000000001",
    idpUserId: `local:${EMAIL}`,
    email: EMAIL,
    displayName: "member",
    isOwner: false,
    mustChangePassword: false,
    credentialVersion: 2,
    ...row,
  }
}

mock.module("#db", () => ({
  db: () => ({
    select: () => ({ from: () => ({ where: () => ({ limit: async () => state.rows.map(userRow) }) }) }),
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: async () => {
          state.updates.push(values)
        },
      }),
    }),
  }),
}))
mock.module("./auto-provision", () => ({ ensureTenant: async () => "tenant" }))
mock.module("./local-auth", () => ({
  LocalAuth: {
    LOCAL_ADMIN_GROUP: "local_admin_group",
    hashPassword: async () => ({ passwordHash: "$argon2id$rehashed" }),
    matchPassword: async (stored: Stored, password: string) => {
      state.matchCalls.push(stored)
      return stored !== null && stored.passwordHash === REAL_HASH && password === RIGHT
    },
    passwordPolicyError: async () => null,
  },
}))

const { LocalAdmin } = await import("./local-admin")

const login = (password = "wrong-password-value") => LocalAdmin.verifyLogin({ email: EMAIL, password })

beforeEach(() => {
  state.rows = []
  state.matchCalls = []
  state.updates = []
})

describe("LocalAdmin.verifyLogin runs the same password work whether or not the account exists", () => {
  test("an unknown account runs matchPassword against no stored password (the decoy)", async () => {
    expect(await login()).toBeNull()
    expect(state.matchCalls).toEqual([null])
  })

  test("a disabled account runs matchPassword against no stored password", async () => {
    state.rows = [{ enabled: false, passwordHash: REAL_HASH }]
    expect(await login(RIGHT)).toBeNull()
    expect(state.matchCalls).toEqual([null])
  })

  test("an account with no password hash runs matchPassword against no stored password", async () => {
    state.rows = [{ enabled: true, passwordHash: null }]
    expect(await login()).toBeNull()
    expect(state.matchCalls).toEqual([null])
  })

  test("a known account with a wrong password runs matchPassword once against its hash", async () => {
    state.rows = [{ enabled: true, passwordHash: REAL_HASH }]
    expect(await login()).toBeNull()
    expect(state.matchCalls).toEqual([{ passwordHash: REAL_HASH }])
  })

  test("the right password signs in without rewriting the hash", async () => {
    state.rows = [{ enabled: true, passwordHash: REAL_HASH }]
    expect((await login(RIGHT))?.email).toBe(EMAIL)
    expect(state.matchCalls).toHaveLength(1)
    expect(state.updates).toEqual([])
  })
})
