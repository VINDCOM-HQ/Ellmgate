import { describe, expect, it } from "bun:test"
import { gatewayEnv } from "./launch"
import { freshState } from "./state"
import {
  DEPLOYMENT_IDENTITY_PATH,
  gatewayTrustEnv,
  readDeploymentIdentity,
  TRUST_ANCHOR_ENV,
  UNSIGNED_TRUST_ENV,
} from "./gateway-trust"

const PIN = `k1_${"A".repeat(16)}:${"B".repeat(43)}`

const identity = {
  deploymentId: "11111111-1111-4111-8111-111111111111",
  consoleUrl: "http://127.0.0.1:5310",
  signingKey: { kid: `k1_${"A".repeat(16)}`, publicKey: "B".repeat(43) },
  pinnedKey: PIN,
  deploymentFingerprint: "0123456789abcdef0123456789abcdef",
}

const cell = {
  id: "community",
  description: "Community",
  gateway: { manifest: "packages/gateway/Cargo.toml", bin: "ellmgate-gateway" },
  licence: "community" as const,
  entitlement: false,
  sources: ["packages/gateway/**"],
  engine: { manifest: "packages/ellmgate-engine/Cargo.toml", bin: "ellmgate-engine", features: [] },
}

describe("the conformance gateway's trust", () => {
  it("pins the gateway to the console's config signing key as a real deployment does", () => {
    expect(gatewayTrustEnv(PIN, {})).toEqual({ [TRUST_ANCHOR_ENV]: PIN })
  })

  it("runs unpinned only for a case that asks for unsigned trust", () => {
    expect(gatewayTrustEnv(PIN, { [UNSIGNED_TRUST_ENV]: "true" })).toEqual({ [UNSIGNED_TRUST_ENV]: "true" })
    expect(gatewayTrustEnv(null, { [UNSIGNED_TRUST_ENV]: "true" })).toEqual({ [UNSIGNED_TRUST_ENV]: "true" })
  })

  it("refuses to start a gateway before the stack has read the pin, rather than falling back to unsigned trust", () => {
    expect(() => gatewayTrustEnv(null, {})).toThrow("has not read it yet")
    expect(() => gatewayTrustEnv(null, { [UNSIGNED_TRUST_ENV]: "false" })).toThrow("has not read it yet")
  })

  it("refuses a pin that is not kid:publicKey", () => {
    expect(() => gatewayTrustEnv("not-a-pin", {})).toThrow()
    expect(() => gatewayTrustEnv(`${"k".repeat(65)}:${"B".repeat(43)}`, {})).toThrow()
  })

  it("no longer gives every gateway the unsigned trust switch", () => {
    const env = gatewayEnv(freshState({}), cell, {})
    expect(env[UNSIGNED_TRUST_ENV]).toBeUndefined()
    expect(env[TRUST_ANCHOR_ENV]).toBeUndefined()
    expect(gatewayEnv(freshState({}), cell, gatewayTrustEnv(PIN, {}))[TRUST_ANCHOR_ENV]).toBe(PIN)
  })
})

describe("reading the deployment identity", () => {
  it("reads the pin from the console's enrolment deployment identity", async () => {
    const paths: string[] = []
    const read = await readDeploymentIdentity({
      call: async (_method, path) => {
        paths.push(path)
        return { status: 200, body: { data: identity } }
      },
    })
    expect(paths).toEqual([DEPLOYMENT_IDENTITY_PATH])
    expect(read.pinnedKey).toBe(PIN)
    expect(read.deploymentId).toBe(identity.deploymentId)
  })

  it("fails with the status when the console refuses or answers another shape", async () => {
    await expect(readDeploymentIdentity({ call: async () => ({ status: 403, body: null }) })).rejects.toThrow("403")
    await expect(
      readDeploymentIdentity({ call: async () => ({ status: 200, body: { data: { ...identity, pinnedKey: "x" } } }) }),
    ).rejects.toThrow("200")
  })
})
