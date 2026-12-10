import { beforeEach, describe, expect, it, mock } from "bun:test"
import * as actualLicence from "#lib/server/license-features.ts"

type Recorded = { readonly status: number; readonly options: Record<string, unknown> }

const recorded: Recorded[] = []

mock.module("#lib/server/audit.ts", () => ({
  auditLog: async (_auth: unknown, _request: Request, status: number, options: Record<string, unknown>) => {
    recorded.push({ status, options })
  },
}))

mock.module("#lib/server/license-features.ts", () => ({
  ...actualLicence,
  getEffectiveLicenseContext: async () => ({}),
  hasLicenseFeature: () => false,
}))

const { auditExport } = await import("./audit")

const EXPORT_ID = "5e550000-0000-4000-8000-000000000001"
const actor = {
  tenantId: "a0000000-0000-4000-8000-000000000001",
  subject: "owner-subject",
  email: "owner@example.test",
  consoleUserId: "c0000000-0000-4000-8000-000000000001",
}

function request(method: string): Request {
  return new Request(`https://console.example/api/v1/session-exports/${EXPORT_ID}`, { method })
}

beforeEach(() => {
  recorded.length = 0
})

describe("auditExport", () => {
  it("records an update as a console change naming the changed fields without their values", async () => {
    await auditExport({
      actor,
      request: request("PATCH"),
      action: "update",
      status: 200,
      exportId: EXPORT_ID,
      details: { via: "owner", changed: ["expiresAt", "tag"] },
    })
    expect(recorded).toEqual([
      {
        status: 200,
        options: expect.objectContaining({
          resource: "session_export",
          action: "session_export.update",
          resourceId: EXPORT_ID,
          forceLog: true,
          details: {
            via: "owner",
            actorUserId: actor.consoleUserId,
            change: { v: 1, fields: ["expiresAt", "tag"], masked: ["expiresAt", "tag"] },
          },
        }),
      },
    ])
  })

  it("names the revocation and legal hold columns explicitly", async () => {
    await auditExport({ actor, request: request("POST"), action: "revoke", status: 200, exportId: EXPORT_ID })
    await auditExport({
      actor,
      request: request("PUT"),
      action: "legal_hold_set",
      status: 200,
      exportId: EXPORT_ID,
      details: { legalHold: true },
    })
    const changes = recorded.map((entry) => (entry.options.details as Record<string, unknown>).change)
    expect(changes).toEqual([
      { v: 1, fields: ["revokedAt", "revokedBy"], masked: ["revokedAt", "revokedBy"] },
      { v: 1, fields: ["legalHold", "legalHoldSetAt", "legalHoldSetBy"], masked: ["legalHold", "legalHoldSetAt", "legalHoldSetBy"] },
    ])
  })

  it("masks the export content when an upload stores it", async () => {
    await auditExport({ actor, request: request("POST"), action: "upload", status: 201, exportId: EXPORT_ID })
    expect((recorded[0]?.options.details as Record<string, unknown>).change).toEqual({
      v: 1,
      fields: ["purpose", "content", "grants", "expiresAt"],
      masked: ["purpose", "content", "grants", "expiresAt"],
    })
  })

  it("keeps reads, refusals and gateway events as plain forced audit rows without a change record", async () => {
    await auditExport({ actor, request: request("GET"), action: "view", status: 200, exportId: EXPORT_ID })
    await auditExport({
      actor,
      request: request("DELETE"),
      action: "denied",
      status: 404,
      exportId: EXPORT_ID,
      details: { attempted: "delete" },
    })
    await auditExport({
      actor,
      request: request("PUT"),
      action: "gateway_update",
      status: 200,
      exportId: EXPORT_ID,
      details: { origin: "gateway", changed: ["audience"] },
    })
    expect(recorded.map((entry) => entry.options.action)).toEqual([
      "session_export.view",
      "session_export.denied",
      "session_export.gateway_update",
    ])
    expect(recorded.every((entry) => entry.options.forceLog === true)).toBe(true)
    expect(recorded.some((entry) => "change" in (entry.options.details as Record<string, unknown>))).toBe(false)
    expect((recorded[2]?.options.details as Record<string, unknown>).changed).toEqual(["audience"])
  })
})
