import { describe, it, expect } from "bun:test"
import { initRedis, getCommandClient } from "./redis"
import {
  generateOpaqueToken,
  storeAuthCode,
  consumeAuthCode,
  storeRefreshToken,
  consumeRefreshToken,
  type AuthCodeData,
} from "./oidc-authz"

async function redisReachable(): Promise<boolean> {
  try {
    await initRedis()
    const client = await getCommandClient()
    if (!client) return false
    await client.ping()
    return true
  } catch {
    return false
  }
}

const redisReady = await redisReachable()

function sampleCode(): AuthCodeData {
  return {
    sub: "11111111-1111-1111-1111-111111111111",
    tid: "22222222-2222-2222-2222-222222222222",
    groups: ["local_admin_group"],
    email: "owner@local.test",
    clientId: "ellmgate-gateway",
    codeChallenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  }
}

describe.skipIf(!redisReady)("oidc-authz store (integration — Redis single-use)", () => {
  it("consumeAuthCode returns the data exactly once, then null (replay defense)", async () => {
    const code = generateOpaqueToken()
    const data = sampleCode()
    await storeAuthCode(code, data)

    const first = await consumeAuthCode(code)
    expect(first?.sub).toBe(data.sub)
    expect(first?.codeChallenge).toBe(data.codeChallenge)
    expect(first?.clientId).toBe(data.clientId)

    const second = await consumeAuthCode(code)
    expect(second).toBeNull()
  })

  it("consumeAuthCode returns null for an unknown code", async () => {
    expect(await consumeAuthCode(generateOpaqueToken())).toBeNull()
  })

  it("refresh tokens are single-use (rotation defense)", async () => {
    const token = generateOpaqueToken()
    await storeRefreshToken(token, { sub: "s", tid: "t", groups: [], clientId: "ellmgate-gateway" })

    expect((await consumeRefreshToken(token))?.sub).toBe("s")
    expect(await consumeRefreshToken(token)).toBeNull()
  })
})
