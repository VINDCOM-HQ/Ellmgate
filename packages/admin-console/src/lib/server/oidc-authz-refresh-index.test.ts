import { beforeEach, describe, expect, mock, test } from "bun:test"
import { FakeRedis } from "./fake-redis.test-fixture"

const redis = new FakeRedis()

mock.module("./redis", () => ({
  getCommandClient: async () => redis,
}))

const { storeRefreshToken, consumeRefreshToken, revokeRefreshTokensForUser, consumeAuthCode } = await import(
  "./oidc-authz"
)

const TENANT = "11110000-0000-4000-8000-000000000001"
const FOREIGN_TENANT = "99990000-0000-4000-8000-000000000009"
const USER = "55550000-0000-4000-8000-000000000005"
const OTHER = "66660000-0000-4000-8000-000000000006"

function grant(tid: string, sub: string) {
  return { sub, tid, groups: [], clientId: "ellmgate-tui", authTime: 1, issuedAt: Date.now() }
}

describe("per-user refresh token index", () => {
  beforeEach(() => {
    redis.reset()
  })

  test("revoking a user deletes every refresh token issued to them", async () => {
    await storeRefreshToken("token-a", grant(TENANT, USER), 600)
    await storeRefreshToken("token-b", grant(TENANT, USER), 600)
    expect(await revokeRefreshTokensForUser(TENANT, USER)).toBe(2)
    expect(await consumeRefreshToken("token-a")).toBeNull()
    expect(await consumeRefreshToken("token-b")).toBeNull()
  })

  test("other users, and the same subject in a foreign tenant, keep their refresh tokens", async () => {
    await storeRefreshToken("mine", grant(TENANT, USER), 600)
    await storeRefreshToken("theirs", grant(TENANT, OTHER), 600)
    await storeRefreshToken("foreign", grant(FOREIGN_TENANT, USER), 600)
    expect(await revokeRefreshTokensForUser(TENANT, USER)).toBe(1)
    expect((await consumeRefreshToken("theirs"))?.sub).toBe(OTHER)
    expect((await consumeRefreshToken("foreign"))?.tid).toBe(FOREIGN_TENANT)
  })

  test("consuming a refresh token removes it from the user's index", async () => {
    await storeRefreshToken("rotated", grant(TENANT, USER), 600)
    expect((await consumeRefreshToken("rotated"))?.sub).toBe(USER)
    expect(await revokeRefreshTokensForUser(TENANT, USER)).toBe(0)
  })

  test("the index outlives the longest refresh token it lists", async () => {
    await storeRefreshToken("long", grant(TENANT, USER), 3_600)
    await storeRefreshToken("short", grant(TENANT, USER), 60)
    expect(redis.ttlOf(`oidc:refresh-user:${TENANT}:${USER}`)).toBe(3_600)
  })

  test("revoking a user with no refresh tokens is a no-op", async () => {
    expect(await revokeRefreshTokensForUser(TENANT, USER)).toBe(0)
  })
})

describe("stored grant validation", () => {
  beforeEach(() => {
    redis.reset()
  })

  test("a refresh token round-trips its credential version", async () => {
    await storeRefreshToken("versioned", { ...grant(TENANT, USER), credentialVersion: 4 }, 600)
    expect((await consumeRefreshToken("versioned"))?.credentialVersion).toBe(4)
  })

  test.each([
    ["an unknown field", { ...grant(TENANT, USER), admin: true }],
    ["a non-string subject", { ...grant(TENANT, USER), sub: 42 }],
    ["a negative credential version", { ...grant(TENANT, USER), credentialVersion: -1 }],
    ["missing groups", { sub: USER, tid: TENANT, clientId: "ellmgate-tui" }],
  ])("a stored refresh grant with %s is refused, not trusted", async (_, value) => {
    await redis.set(`oidc:refresh:tampered`, JSON.stringify(value), "EX", 600)
    expect(await consumeRefreshToken("tampered")).toBeNull()
  })

  test("a stored refresh grant that is not JSON is refused", async () => {
    await redis.set(`oidc:refresh:garbage`, "{not json", "EX", 600)
    expect(await consumeRefreshToken("garbage")).toBeNull()
  })

  test("a stored authorization code with an unknown field is refused", async () => {
    await redis.set(
      `oidc:code:tampered`,
      JSON.stringify({
        sub: USER,
        tid: TENANT,
        groups: [],
        clientId: "ellmgate-tui",
        redirectUri: "http://127.0.0.1:1/cb",
        codeChallenge: "c",
        extra: 1,
      }),
      "EX",
      60,
    )
    expect(await consumeAuthCode("tampered")).toBeNull()
  })
})
