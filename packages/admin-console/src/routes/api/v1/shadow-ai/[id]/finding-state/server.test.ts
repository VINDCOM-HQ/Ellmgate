import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import { EnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

const DEVICE = "d1000000-0000-4000-8000-000000000001"
const FOREIGN = "f1000000-0000-4000-8000-000000000009"
const COMPONENT = "model.ollama.models/llama3.2:3b"

let authMode: "admin" | "viewer" | "anonymous" = "admin"
let licensed = true
let editionPresent = true
const writes: Array<Record<string, unknown>> = []
const audits: Array<Record<string, unknown> | undefined> = []

const CONSOLE_USER = "d1000000-0000-4000-8000-0000000000c1"

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async (_request: unknown, role: unknown) => {
    if (authMode === "anonymous") throw new ApiError(401, "Unauthorized")
    if (authMode === "viewer" && role === "manage_security") throw new ApiError(403, "Insufficient permissions")
    return { tenantId: "tenant-1", userId: "subject-1" }
  },
}))
mock.module("#lib/server/actor-user.ts", () => ({ resolveActorUserId: async () => CONSOLE_USER }))
import * as actualAudit from "#lib/server/audit.ts"
mock.module("#lib/server/audit.ts", () => ({
  ...actualAudit,
  auditLog: async (_auth: unknown, _request: unknown, _status: number, options?: Record<string, unknown>) => {
    audits.push(options)
  },
}))
mock.module("#lib/server/license-features.ts", () => ({
  requireLicenseFeature: async (_tenantId: string, feature: string) => {
    if (feature !== "shadowAi" || !licensed) throw new ApiError(403, "This feature requires an Enterprise license.")
  },
}))
mock.module("#lib/server/enterprise/loaders/shadow-ai.ts", () => ({
  loadShadowAi: async () => {
    if (!editionPresent) throw new EnterpriseEditionRequired()
    return {
      setFindingState: async (input: Record<string, unknown>) => {
        writes.push(input)
        if (input.findingId !== DEVICE) throw new ApiError(404, "This device does not report that component")
        return {
          status: input.status,
          ...(input.reason === undefined ? {} : { reason: input.reason }),
          ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
          updatedAt: "2026-12-08T00:00:00.000Z",
        }
      },
    }
  },
}))

const { PUT } = await import("./+server")

function put(id: string, body: unknown, query = ""): Promise<Response> {
  const target = new URL(`http://localhost/api/v1/shadow-ai/${id}/finding-state${query}`)
  const request = new Request(target, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })
  return PUT({ request, url: target, params: { id } } as never) as Promise<Response>
}

describe("/api/v1/shadow-ai/{id}/finding-state", () => {
  beforeEach(() => {
    authMode = "admin"
    licensed = true
    editionPresent = true
    writes.length = 0
    audits.length = 0
  })

  it("accepts a risk with a reason and expiry, and audits it without the reason text", async () => {
    const response = await put(DEVICE, {
      componentId: COMPONENT,
      status: "risk_accepted",
      reason: "Research pilot",
      expiresAt: "2027-01-31T00:00:00.000Z",
    })
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(writes).toEqual([
      {
        tenantId: "tenant-1",
        userId: CONSOLE_USER,
        findingId: DEVICE,
        componentId: COMPONENT,
        status: "risk_accepted",
        reason: "Research pilot",
        expiresAt: "2027-01-31T00:00:00.000Z",
      },
    ])
    expect(audits).toEqual([
      {
        action: "shadow_ai_finding.state",
        resource: "shadow_ai_finding",
        resourceId: DEVICE,
        forceLog: true,
        details: {
          componentId: COMPONENT,
          status: "risk_accepted",
          reasonGiven: true,
          expiryGiven: true,
          change: { v: 1, fields: ["status", "reason", "expiresAt"], masked: ["reason"] },
        },
      },
    ])
  })

  it("answers 404 for a device outside the deployment and audits nothing", async () => {
    expect((await put(FOREIGN, { componentId: COMPONENT, status: "acknowledged" })).status).toBe(404)
    expect(audits).toEqual([])
  })

  it("refuses states that need a reason or expiry without them, and manual remediation", async () => {
    expect((await put(DEVICE, { componentId: COMPONENT, status: "risk_accepted", reason: "x" })).status).toBe(400)
    expect((await put(DEVICE, { componentId: COMPONENT, status: "false_positive" })).status).toBe(400)
    expect(
      (await put(DEVICE, { componentId: COMPONENT, status: "acknowledged", expiresAt: "2027-01-01T00:00:00.000Z" }))
        .status,
    ).toBe(400)
    expect((await put(DEVICE, { componentId: COMPONENT, status: "remediated" })).status).toBe(400)
    expect(writes).toEqual([])
  })

  it("refuses malformed ids, component ids and unexpected fields or query parameters", async () => {
    expect((await put("not-a-uuid", { componentId: COMPONENT, status: "acknowledged" })).status).toBe(400)
    expect((await put(DEVICE, { componentId: "../etc", status: "acknowledged" })).status).toBe(400)
    expect((await put(DEVICE, { componentId: COMPONENT, status: "acknowledged", owner: "x" })).status).toBe(400)
    expect((await put(DEVICE, { componentId: COMPONENT, status: "acknowledged" }, "?tenantId=x")).status).toBe(400)
    expect(writes).toEqual([])
  })

  it("needs a security manager, the licence and the Enterprise edition", async () => {
    const body = { componentId: COMPONENT, status: "acknowledged" }
    authMode = "anonymous"
    expect((await put(DEVICE, body)).status).toBe(401)
    authMode = "viewer"
    expect((await put(DEVICE, body)).status).toBe(403)
    authMode = "admin"
    licensed = false
    expect((await put(DEVICE, body)).status).toBe(403)
    licensed = true
    editionPresent = false
    expect((await put(DEVICE, body)).status).toBe(403)
    expect(writes).toEqual([])
  })
})
