import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test"
import { join } from "node:path"
import { EnrollmentToken } from "@vindcom/platform-core/schemas/enrollment-token"
import { ApiError } from "#lib/server/api-utils.ts"
import * as actualEnv from "#runtime-env"

const vectors = (await Bun.file(
  join(import.meta.dir, "../../../../../../platform-core/test/fixtures/enrollment/protocol-vectors.json"),
).json()) as {
  configSigningKey: { kid: string; publicKey: string }
  serverProof: { deploymentId: string }
  deploymentFingerprint: { fingerprint: string }
}

const TENANT = vectors.serverProof.deploymentId
const KEY = { kid: vectors.configSigningKey.kid, publicKey: vectors.configSigningKey.publicKey }

let authFailure: ApiError | null
let consoleUrl: string | undefined
const keyLookups: string[] = []

mock.module("#runtime-env", () => ({ ...actualEnv, env: () => ({ ADMIN_CONSOLE_URL: consoleUrl }) }))
mock.module("#lib/server/auth.ts", () => ({
  requireRole: async () => {
    if (authFailure) throw authFailure
    return { tenantId: TENANT, userId: "admin", email: "admin@example.test", roles: ["admin"], session: null }
  },
}))
mock.module("#lib/server/config-signing-keys.ts", () => ({
  loadActivePublicKey: async (tenantId: string) => {
    keyLookups.push(tenantId)
    return KEY
  },
}))

const { GET } = await import("./+server")

function call() {
  return GET({ request: new Request("https://console.example.com/api/v1/enrollment-deployment") } as never)
}

beforeEach(() => {
  authFailure = null
  consoleUrl = "https://Console.Example.com:443/"
  keyLookups.length = 0
})

afterAll(() => mock.restore())

describe("GET /api/v1/enrollment-deployment", () => {
  it("returns the deployment id, the active key and the shared fingerprint for the caller's deployment", async () => {
    const res = await call()
    expect(res.status).toBe(200)
    expect(res.headers.get("cache-control")).toBe("no-store")
    const { data } = await res.json()
    expect(EnrollmentToken.DeploymentIdentity.parse(data)).toEqual({
      deploymentId: TENANT,
      consoleUrl: "https://console.example.com",
      signingKey: KEY,
      pinnedKey: `${KEY.kid}:${KEY.publicKey}`,
      deploymentFingerprint: vectors.deploymentFingerprint.fingerprint,
    })
    expect(keyLookups).toEqual([TENANT])
  })

  it("reports a missing console URL as null instead of guessing", async () => {
    consoleUrl = undefined
    const { data } = await (await call()).json()
    expect(data.consoleUrl).toBeNull()
  })

  it("requires authentication and the admin permission", async () => {
    authFailure = new ApiError(401, "Missing or invalid authentication")
    expect((await call()).status).toBe(401)
    authFailure = new ApiError(403, "Insufficient permissions: admin role required")
    expect((await call()).status).toBe(403)
    expect(keyLookups).toEqual([])
  })
})
