import { beforeEach, describe, expect, test } from "bun:test"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { EnrollmentProtocol } from "@vindcom/platform-core/enrollment/protocol"
import type { DeviceActivation } from "./device-proof"
import { requireDeviceAgent, type DeviceAgentCallerDeps } from "./device-agent-caller"

const TENANT = "11111111-1111-4111-8111-111111111111"
const ENROLLMENT = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const NOW = new Date("2027-01-15T08:00:00.000Z")
const NOW_S = Math.floor(NOW.getTime() / 1000)

const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair
const deviceKeyPub = ConfigSignature.base64UrlEncode(
  new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)),
)
const thumbprint = await EnrollmentProtocol.deviceKeyThumbprint(deviceKeyPub)

let activation: DeviceActivation
let nonces: Set<string>
let storeDown: boolean
let licensed: boolean
let allowed: boolean

function deps(): DeviceAgentCallerDeps {
  return {
    proof: () => ({
      now: () => NOW,
      findActivation: async (id) => (activation.id === id ? activation : null),
      reserveNonce: async (enrollmentId, nonce) => {
        if (storeDown) throw new Error("down")
        const key = `${enrollmentId}:${nonce}`
        if (nonces.has(key)) return false
        nonces.add(key)
        return true
      },
    }),
    allow: async () => allowed,
    licensed: async () => licensed,
  }
}

async function request(purpose: EnrollmentProtocol.DeviceProofPurpose, nonce = EnrollmentProtocol.newNonce()) {
  const proof = await EnrollmentProtocol.signDeviceProof(pair.privateKey, purpose, {
    enrollmentId: ENROLLMENT,
    ts: NOW_S,
    nonce,
  })
  return new Request("http://localhost/api/v1/device/agent-heartbeats", {
    method: "POST",
    headers: EnrollmentProtocol.deviceProofHeaders(proof),
  })
}

beforeEach(() => {
  activation = {
    id: ENROLLMENT,
    tenantId: TENANT,
    status: "active",
    deviceKeyPub,
    deviceKeyThumbprint: thumbprint,
    revokedAt: null,
    makThumbprint: null,
    scope: "machine",
  }
  nonces = new Set()
  storeDown = false
  licensed = true
  allowed = true
})

async function status(outcome: Awaited<ReturnType<typeof requireDeviceAgent>>): Promise<number> {
  return outcome.kind === "respond" ? outcome.response.status : 200
}

describe("requireDeviceAgent", () => {
  test("accepts an active, licensed machine enrolment signing for this purpose", async () => {
    const outcome = await requireDeviceAgent(deps(), await request("agent_heartbeat"), "agent_heartbeat")
    expect(outcome).toMatchObject({ kind: "machine", activation: { id: ENROLLMENT, tenantId: TENANT } })
  })

  test("refuses a proof signed for another device agent purpose", async () => {
    expect(await status(await requireDeviceAgent(deps(), await request("agent_policy"), "agent_heartbeat"))).toBe(401)
  })

  test("refuses a person's enrolment, an unclassified one and an unenrolled machine", async () => {
    for (const scope of ["user", null] as const) {
      activation = { ...activation, scope }
      expect(await status(await requireDeviceAgent(deps(), await request("agent_heartbeat"), "agent_heartbeat"))).toBe(
        401,
      )
    }
    activation = { ...activation, scope: "machine", status: "unenrolled" }
    expect(await status(await requireDeviceAgent(deps(), await request("agent_heartbeat"), "agent_heartbeat"))).toBe(
      401,
    )
  })

  test("refuses a replayed proof and a request with no proof", async () => {
    const nonce = EnrollmentProtocol.newNonce()
    expect((await requireDeviceAgent(deps(), await request("agent_heartbeat", nonce), "agent_heartbeat")).kind).toBe(
      "machine",
    )
    expect(
      await status(await requireDeviceAgent(deps(), await request("agent_heartbeat", nonce), "agent_heartbeat")),
    ).toBe(401)
    const bare = new Request("http://localhost/api/v1/device/agent-heartbeats", { method: "POST" })
    expect(await status(await requireDeviceAgent(deps(), bare, "agent_heartbeat"))).toBe(401)
  })

  test("answers 503 when the nonce store is down and 429 when the machine sends too often", async () => {
    storeDown = true
    expect(await status(await requireDeviceAgent(deps(), await request("agent_heartbeat"), "agent_heartbeat"))).toBe(
      503,
    )
    storeDown = false
    allowed = false
    expect(await status(await requireDeviceAgent(deps(), await request("agent_heartbeat"), "agent_heartbeat"))).toBe(
      429,
    )
  })

  test("refuses a deployment without the Shadow AI licence", async () => {
    licensed = false
    const refused = await requireDeviceAgent(deps(), await request("agent_heartbeat"), "agent_heartbeat").then(
      () => null,
      (error: unknown) => error as { status?: number; code?: string },
    )
    expect(refused?.status).toBe(403)
  })
})
