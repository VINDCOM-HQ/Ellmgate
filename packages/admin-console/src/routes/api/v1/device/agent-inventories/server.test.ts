import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"
import { createMemoryDedupeStore, useDedupeStore } from "#lib/server/operational-log-idempotency.ts"

const DEVICE = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f"
const ACCOUNT = "a".repeat(42) + "A"

let callerKind: "machine" | "refused" | "unlicensed" = "machine"
let editionPresent = true
let complete = true
const recorded: Array<Record<string, unknown>> = []
const notified: string[] = []

mock.module("#lib/server/enrollment/device-agent-caller.ts", () => ({
  allowDeviceAgentAddress: async () => true,
  requireDeviceAgent: async (_deps: unknown, _request: Request, purpose: string) => {
    expect(purpose).toBe("agent_inventory")
    if (callerKind === "refused")
      return { kind: "respond", response: Response.json({ error: { code: "device_proof_failed" } }, { status: 401 }) }
    if (callerKind === "unlicensed") throw new ApiError(403, "licence", "license_required")
    return { kind: "machine", activation: { id: DEVICE, tenantId: "tenant-1" }, proof: { nonce: "n" } }
  },
}))
mock.module("#lib/server/enterprise/loaders/shadow-ai.ts", () => ({
  loadShadowAi: async () => {
    if (!editionPresent) throw new EnterpriseEditionRequired()
    return {
      recordMachineInventory: async (input: Record<string, unknown>) => {
        recorded.push(input)
        return {
          notices: [{ deviceId: "row-1", findings: [{}] }],
          failedPeople: complete ? 0 : 1,
          linkedAccounts: 1,
          unlinkedAccounts: 0,
          complete,
        }
      },
      notifyNewFindings: async (notice: { deviceId: string }) => {
        notified.push(notice.deviceId)
      },
    }
  },
}))

const { POST } = await import("./+server")

const INVENTORY = {
  schemaVersion: 1,
  catalogueVersion: "2026.12.1",
  platform: "win32",
  scannedAt: "2026-12-09T10:00:00.000Z",
  sources: ["cli_tool"],
  accounts: [
    {
      osAccount: ACCOUNT,
      truncated: false,
      findings: [
        {
          componentId: "cli.ollama.ollama",
          catalogueId: "cli.ollama.ollama",
          name: "Ollama CLI",
          vendor: "Ollama",
          source: "cli_tool",
          firstSeenAt: "2026-12-01T00:00:00.000Z",
        },
      ],
    },
  ],
}

function post(body: unknown, key: string | null = Bun.randomUUIDv7()): Promise<Response> {
  const request = new Request("http://localhost/api/v1/device/agent-inventories", {
    method: "POST",
    headers: { "content-type": "application/json", ...(key === null ? {} : { "idempotency-key": key }) },
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
  return POST({ request } as never) as Promise<Response>
}

describe("POST /api/v1/device/agent-inventories", () => {
  beforeEach(() => {
    callerKind = "machine"
    editionPresent = true
    complete = true
    recorded.length = 0
    notified.length = 0
    useDedupeStore(createMemoryDedupeStore())
  })

  it("records the machine's inventory for the verified enrolment and raises alerts for what it returns", async () => {
    const response = await post(INVENTORY)
    expect(response.status).toBe(202)
    expect(recorded).toHaveLength(1)
    expect(recorded[0]).toMatchObject({ tenantId: "tenant-1", deviceId: DEVICE, inventory: INVENTORY })
    await Promise.resolve()
    expect(notified).toEqual(["row-1"])
  })

  it("answers a replay with the same key from the first result without recording again", async () => {
    const key = Bun.randomUUIDv7()
    expect((await post(INVENTORY, key)).status).toBe(202)
    expect((await post(INVENTORY, key)).status).toBe(200)
    expect(recorded).toHaveLength(1)
  })

  it("needs an idempotency key and a strict body", async () => {
    expect((await post(INVENTORY, null)).status).toBe(400)
    expect((await post({ ...INVENTORY, hostname: "spoofed" })).status).toBe(400)
    expect((await post({ ...INVENTORY, accounts: [INVENTORY.accounts[0], INVENTORY.accounts[0]] })).status).toBe(400)
    expect((await post("{not json")).status).toBe(400)
    expect(recorded).toEqual([])
  })

  it("passes on the caller's refusal, a missing licence and a missing Enterprise package", async () => {
    callerKind = "refused"
    expect((await post(INVENTORY)).status).toBe(401)
    callerKind = "unlicensed"
    expect((await post(INVENTORY)).status).toBe(403)
    callerKind = "machine"
    editionPresent = false
    expect((await post(INVENTORY)).status).toBe(403)
    expect(recorded).toEqual([])
  })

  it("raises the alerts it could and asks the machine to retry when part of the inventory was not stored", async () => {
    complete = false
    const key = Bun.randomUUIDv7()
    const response = await post(INVENTORY, key)
    expect(response.status).toBe(503)
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("shadow_ai_inventory_incomplete")
    await Promise.resolve()
    expect(notified).toEqual(["row-1"])
    complete = true
    expect((await post(INVENTORY, key)).status).toBe(202)
    expect(recorded).toHaveLength(2)
    expect((await post(INVENTORY, key)).status).toBe(200)
    expect(recorded).toHaveLength(2)
  })
})
