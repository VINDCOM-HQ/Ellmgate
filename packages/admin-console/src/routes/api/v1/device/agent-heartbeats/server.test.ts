import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

const DEVICE = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"

let callerKind: "machine" | "refused" | "unlicensed" = "machine"
let addressAllowed = true
let editionPresent = true
const recorded: Array<Record<string, unknown>> = []

mock.module("#lib/server/shadow-ai-agent-policy-context.ts", () => ({
  shadowAiAgentPolicyContext: () => ({ gatewayUrl: "https://gateway.example.test" }),
}))
mock.module("#lib/server/enrollment/device-agent-caller.ts", () => ({
  allowDeviceAgentAddress: async () => addressAllowed,
  requireDeviceAgent: async (_deps: unknown, _request: Request, purpose: string) => {
    expect(purpose).toBe("agent_heartbeat")
    if (callerKind === "refused")
      return { kind: "respond", response: Response.json({ error: { code: "device_proof_failed" } }, { status: 401 }) }
    if (callerKind === "unlicensed") throw new ApiError(403, "licence", "license_required")
    return { kind: "machine", activation: { id: DEVICE, tenantId: "tenant-1" } }
  },
}))
mock.module("#lib/server/enterprise/loaders/shadow-ai.ts", () => ({
  loadShadowAi: async () => {
    if (!editionPresent) throw new EnterpriseEditionRequired()
    return {
      recordAgentHeartbeat: async (input: Record<string, unknown>) => {
        recorded.push(input)
        return { policyVersion: null }
      },
    }
  },
}))

const { POST } = await import("./+server")

const HEARTBEAT = {
  schemaVersion: 1,
  agentVersion: "1.0.0",
  platform: "linux",
  policyVersion: null,
  catalogueVersion: "2026.12.1",
  lastInventoryAt: null,
  signals: ["service_restarted"],
}

function post(body: unknown): Promise<Response> {
  const request = new Request("http://localhost/api/v1/device/agent-heartbeats", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
  return POST({ request } as never) as Promise<Response>
}

describe("POST /api/v1/device/agent-heartbeats", () => {
  beforeEach(() => {
    callerKind = "machine"
    addressAllowed = true
    editionPresent = true
    recorded.length = 0
  })

  it("records the heartbeat for the verified machine and answers without caching", async () => {
    const response = await post(HEARTBEAT)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(await response.json()).toEqual({ data: { accepted: true, policyVersion: null } })
    expect(recorded).toHaveLength(1)
    expect(recorded[0]).toMatchObject({ tenantId: "tenant-1", deviceId: DEVICE, heartbeat: HEARTBEAT })
  })

  it("refuses an unknown field, free text and an unreadable body from a verified machine", async () => {
    expect((await post({ ...HEARTBEAT, hostname: "spoofed" })).status).toBe(400)
    expect((await post({ ...HEARTBEAT, agentVersion: "1.0.0; rm -rf" })).status).toBe(400)
    expect((await post("{not json")).status).toBe(400)
    expect(recorded).toEqual([])
  })

  it("passes on the caller's refusal, a missing licence and a missing Enterprise package", async () => {
    callerKind = "refused"
    expect((await post(HEARTBEAT)).status).toBe(401)
    callerKind = "unlicensed"
    expect((await post(HEARTBEAT)).status).toBe(403)
    callerKind = "machine"
    editionPresent = false
    expect((await post(HEARTBEAT)).status).toBe(403)
    expect(recorded).toEqual([])
  })

  it("answers 429 when the address sends too often", async () => {
    addressAllowed = false
    expect((await post(HEARTBEAT)).status).toBe(429)
    expect(recorded).toEqual([])
  })
})
