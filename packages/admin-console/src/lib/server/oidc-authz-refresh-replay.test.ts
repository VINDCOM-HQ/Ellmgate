import { beforeEach, describe, expect, mock, test } from "bun:test"
import { createHash } from "node:crypto"
import { FakeRedis } from "./fake-redis.test-fixture"

const redis = new FakeRedis()

mock.module("./redis", () => ({
  getCommandClient: async () => redis,
}))

const {
  storeRefreshToken,
  consumeRefreshToken,
  takeReplayedRefresh,
  revokeRefreshTokenForClient,
  REFRESH_REUSE_GRACE_MS,
  USED_REFRESH_TTL_SECONDS,
} = await import("./oidc-authz")

const TENANT = "11110000-0000-4000-8000-000000000001"
const USER = "55550000-0000-4000-8000-000000000005"
const FAMILY = "F".repeat(43)
const OTHER_FAMILY = "G".repeat(43)

function grant(overrides: Record<string, unknown> = {}) {
  return {
    sub: USER,
    tid: TENANT,
    groups: [],
    clientId: "ellmgate-webui",
    authTime: 1,
    issuedAt: Date.now(),
    family: FAMILY,
    ...overrides,
  }
}

describe("refresh token reuse tombstone", () => {
  beforeEach(() => redis.reset())

  test("a token never issued has no tombstone", async () => {
    expect(await takeReplayedRefresh("never-issued")).toBeNull()
  })

  test("a token reused within the grace window is reported as a benign race and keeps its tombstone", async () => {
    await storeRefreshToken("rotated", grant(), 600)
    const consumedAt = Date.now()
    expect(await consumeRefreshToken("rotated")).not.toBeNull()
    const race = await takeReplayedRefresh("rotated", consumedAt + 1_000)
    expect(race).toMatchObject({ kind: "within_grace", used: { family: FAMILY, tid: TENANT, sub: USER } })
    expect((await takeReplayedRefresh("rotated", consumedAt + 2_000))?.kind).toBe("within_grace")
  })

  test("a token reused after the grace window is reported once as a replay", async () => {
    await storeRefreshToken("stolen", grant(), 600)
    const consumedAt = Date.now()
    await consumeRefreshToken("stolen")
    const replay = await takeReplayedRefresh("stolen", consumedAt + REFRESH_REUSE_GRACE_MS + 1_000)
    expect(replay).toMatchObject({ kind: "replayed", used: { family: FAMILY, tid: TENANT, sub: USER } })
    expect(await takeReplayedRefresh("stolen", consumedAt + REFRESH_REUSE_GRACE_MS + 2_000)).toBeNull()
  })

  test("the tombstone is keyed by a hash of the token and expires", async () => {
    await storeRefreshToken("secret-refresh-value", grant(), 600)
    await consumeRefreshToken("secret-refresh-value")
    const hashed = `oidc:refresh-used:${createHash("sha256").update("secret-refresh-value", "utf8").digest("hex")}`
    expect(redis.hasKey("oidc:refresh-used:secret-refresh-value")).toBe(false)
    expect(redis.hasKey(hashed)).toBe(true)
    expect(redis.ttlOf(hashed)).toBe(USED_REFRESH_TTL_SECONDS)
    expect(USED_REFRESH_TTL_SECONDS).toBeGreaterThan(REFRESH_REUSE_GRACE_MS / 1000)
  })

  test("a token without a family leaves no tombstone", async () => {
    const { family: _omitted, ...familyless } = grant()
    await storeRefreshToken("legacy", familyless, 600)
    await consumeRefreshToken("legacy")
    expect(await takeReplayedRefresh("legacy", Date.now() + REFRESH_REUSE_GRACE_MS + 1_000)).toBeNull()
  })
})

describe("revokeRefreshTokenForClient", () => {
  beforeEach(() => redis.reset())

  test("revokes every refresh token in the presented token's family", async () => {
    await storeRefreshToken("current", grant(), 600)
    await storeRefreshToken("sibling", grant(), 600)
    await storeRefreshToken("unrelated", grant({ family: OTHER_FAMILY }), 600)
    const revoked = await revokeRefreshTokenForClient("current", "ellmgate-webui")
    expect(revoked).toMatchObject({ tid: TENANT, sub: USER })
    expect(await consumeRefreshToken("current")).toBeNull()
    expect(await consumeRefreshToken("sibling")).toBeNull()
    expect(await consumeRefreshToken("unrelated")).not.toBeNull()
  })

  test("revokes a family-less token on its own", async () => {
    const { family: _omitted, ...familyless } = grant()
    await storeRefreshToken("alone", familyless, 600)
    expect(await revokeRefreshTokenForClient("alone", "ellmgate-webui")).not.toBeNull()
    expect(await consumeRefreshToken("alone")).toBeNull()
  })

  test("never revokes a token issued to another client", async () => {
    await storeRefreshToken("tui-token", grant({ clientId: "ellmgate-tui" }), 600)
    expect(await revokeRefreshTokenForClient("tui-token", "ellmgate-webui")).toBeNull()
    expect(await consumeRefreshToken("tui-token")).not.toBeNull()
  })

  test("answers null for an unknown token", async () => {
    expect(await revokeRefreshTokenForClient("unknown", "ellmgate-webui")).toBeNull()
  })

  test("leaves no reuse tombstone, so a revoked token is never mistaken for a replay", async () => {
    await storeRefreshToken("revoked", grant(), 600)
    await revokeRefreshTokenForClient("revoked", "ellmgate-webui")
    expect(await takeReplayedRefresh("revoked", Date.now() + REFRESH_REUSE_GRACE_MS + 1_000)).toBeNull()
  })
})
