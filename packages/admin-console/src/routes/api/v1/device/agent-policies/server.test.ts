import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

const DEVICE = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const POLICY = { rawBody: '{"schemaVersion":1}', version: "a".repeat(64) }

let callerKind: "machine" | "refused" | "unlicensed" = "machine"
let addressAllowed = true
let editionPresent = true
let policy: typeof POLICY | null = POLICY
const signed: Array<Record<string, unknown>> = []

mock.module("#lib/server/shadow-ai-agent-policy-context.ts", () => ({
  shadowAiAgentPolicyContext: () => ({ gatewayUrl: "https://gateway.example.test" }),
}))
mock.module("#lib/server/enrollment/device-agent-caller.ts", () => ({
  allowDeviceAgentAddress: async () => addressAllowed,
  requireDeviceAgent: async (_deps: unknown, _request: Request, purpose: string) => {
    expect(purpose).toBe("agent_policy")
    if (callerKind === "refused")
      return { kind: "respond", response: Response.json({ error: { code: "device_proof_failed" } }, { status: 401 }) }
    if (callerKind === "unlicensed") throw new ApiError(403, "licence", "license_required")
    return {
      kind: "machine",
      activation: { id: DEVICE, tenantId: "tenant-1", deviceKeyThumbprint: "thumb" },
      proof: { nonce: "proof-nonce" },
    }
  },
}))
mock.module("#lib/server/enrollment/user-key-signing.ts", () => ({
  loadUserKeySigner: async (tenantId: string) => ({
    signAgentPolicy: async (input: Record<string, unknown>) => {
      signed.push({ tenantId, ...input })
      return "signed-envelope"
    },
  }),
}))
mock.module("#lib/server/enterprise/loaders/shadow-ai.ts", () => ({
  loadShadowAi: async () => {
    if (!editionPresent) throw new EnterpriseEditionRequired()
    return { agentPolicy: async () => policy }
  },
}))

const { GET } = await import("./+server")

function get(): Promise<Response> {
  return GET({ request: new Request("http://localhost/api/v1/device/agent-policies") } as never) as Promise<Response>
}

describe("GET /api/v1/device/agent-policies", () => {
  beforeEach(() => {
    callerKind = "machine"
    addressAllowed = true
    editionPresent = true
    policy = POLICY
    signed.length = 0
  })

  it("answers the policy signed for this machine, its device key and the proof nonce", async () => {
    const response = await get()
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(response.headers.get("x-ellmgate-config-signature")).toBe("signed-envelope")
    expect(await response.text()).toBe(POLICY.rawBody)
    expect(signed).toEqual([
      { tenantId: "tenant-1", enrollmentId: DEVICE, nonce: "proof-nonce", audience: "thumb", rawBody: POLICY.rawBody },
    ])
  })

  it("answers 503 when the catalogue is not available and signs nothing", async () => {
    policy = null
    expect((await get()).status).toBe(503)
    expect(signed).toEqual([])
  })

  it("passes on refusals, a missing licence, a missing Enterprise package and the address limit", async () => {
    callerKind = "refused"
    expect((await get()).status).toBe(401)
    callerKind = "unlicensed"
    expect((await get()).status).toBe(403)
    callerKind = "machine"
    editionPresent = false
    expect((await get()).status).toBe(403)
    editionPresent = true
    addressAllowed = false
    expect((await get()).status).toBe(429)
    expect(signed).toEqual([])
  })
})
