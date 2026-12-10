import { describe, expect, it } from "bun:test"
import { createRoot, createSignal } from "solid-js"
import { GatewayRequestError, type GatewayClient, type GatewaySession } from "@/api/gateway-client"
import type { SessionBroadcast, SessionBroadcastKind } from "@/utils/session-broadcast"
import { createGatewayShareOrganiser } from "./gateway-share-organiser"

const SESSION = "0192f7a0-0000-7000-8000-000000000001"
const OTHER = "0192f7a0-0000-7000-8000-000000000002"

function session(id: string, shared: boolean): GatewaySession {
  return {
    id,
    title: "Plan",
    tags: [],
    modelId: null,
    providerId: null,
    activeLeafId: null,
    archivedAt: null,
    folderId: null,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    ...(shared ? { shared: true } : {}),
  }
}

const policyView = (sharingAllowed: boolean, downloadAllowed = true) => ({
  sharingAllowed,
  downloadAllowed,
  policy: {
    enabled: sharingAllowed,
    defaultTtlDays: 30,
    maxTtlDays: 90,
    allowedPurposes: ["colleague" as const],
    audience: { users: true, roles: true, departments: true, includeSubDepartments: true },
    supportRoleIds: [],
    ownerCanDownload: downloadAllowed,
  },
})

async function settle(): Promise<void> {
  for (let round = 0; round < 3; round += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

function harness(client: Partial<GatewayClient>) {
  const sent: SessionBroadcastKind[] = []
  const broadcast: SessionBroadcast = { notify: (kind) => sent.push(kind), listen: () => () => {}, close() {} }
  const [rawSessions] = createSignal<GatewaySession[]>([session(SESSION, true), session(OTHER, false)])
  let refetches = 0
  let dispose = () => {}
  const organiser = createRoot((d) => {
    dispose = d
    return createGatewayShareOrganiser({
      client: client as GatewayClient,
      broadcast,
      rawSessions,
      refetchSessions: () => {
        refetches += 1
      },
      setFlowError: () => {},
    })
  })
  return { organiser, sent, refetches: () => refetches, dispose }
}

describe("createGatewayShareOrganiser", () => {
  it("reads the shared flag from the session list", () => {
    const h = harness({ getSharePolicy: async () => policyView(true) })
    expect(h.organiser.sessionShared(SESSION)).toBe(true)
    expect(h.organiser.sessionShared(OTHER)).toBe(false)
    h.dispose()
  })

  it("allows sharing only when the gateway says the console policy does, and fails closed", async () => {
    const allowed = harness({ getSharePolicy: async () => policyView(true) })
    await settle()
    expect(allowed.organiser.sharingAllowed()).toBe(true)
    allowed.dispose()
    const off = harness({ getSharePolicy: async () => policyView(false) })
    await settle()
    expect(off.organiser.sharingAllowed()).toBe(false)
    off.dispose()
    let calls = 0
    const broken = harness({
      getSharePolicy: async () => {
        calls += 1
        throw new GatewayRequestError(503, "down", null)
      },
    })
    await settle()
    expect(broken.organiser.sharingAllowed()).toBe(false)
    broken.organiser.ensureSharePolicy()
    await settle()
    expect(calls).toBe(2)
    broken.dispose()
  })

  it("offers downloads only when the gateway says the console policy does, and fails closed", async () => {
    const allowed = harness({ getSharePolicy: async () => policyView(false, true) })
    await settle()
    expect(allowed.organiser.downloadAllowed()).toBe(true)
    allowed.dispose()
    const off = harness({ getSharePolicy: async () => policyView(true, false) })
    await settle()
    expect(off.organiser.downloadAllowed()).toBe(false)
    expect(off.organiser.sharingAllowed()).toBe(true)
    off.dispose()
    const broken = harness({
      getSharePolicy: async () => {
        throw new GatewayRequestError(503, "down", null)
      },
    })
    await settle()
    expect(broken.organiser.downloadAllowed()).toBe(false)
    broken.dispose()
  })

  it("rereads the policy on request so a refused download hides Export", async () => {
    let downloads = true
    const h = harness({ getSharePolicy: async () => policyView(true, downloads) })
    await settle()
    expect(h.organiser.downloadAllowed()).toBe(true)
    downloads = false
    h.organiser.refreshSharePolicy()
    await settle()
    expect(h.organiser.downloadAllowed()).toBe(false)
    h.dispose()
  })

  it("refreshes the chat list after sharing and stopping, so the indicator follows", async () => {
    const h = harness({
      getSharePolicy: async () => policyView(true),
      createShare: async () => ({
        shareId: SESSION,
        exportId: OTHER,
        purpose: "colleague",
        expiresAt: "2026-12-31T00:00:00Z",
      }),
      revokeShare: async () => undefined,
    })
    await h.organiser.shareSession(OTHER, { grants: { users: [SESSION], roles: [], departments: [] } })
    expect(await h.organiser.unshareSession(SESSION)).toBe(true)
    expect(h.refetches()).toBe(2)
    expect(h.sent).toEqual(["session.list.changed", "session.list.changed"])
    h.dispose()
  })

  it("refreshes the chat list when a share turns out to have ended, and passes the error on", async () => {
    const h = harness({
      getSharePolicy: async () => policyView(true),
      getShareAccess: async () => {
        throw new GatewayRequestError(404, "gone", null)
      },
      updateShareAccess: async () => {
        throw new GatewayRequestError(409, "held", "legal_hold")
      },
    })
    await expect(h.organiser.loadShareAccess(SESSION)).rejects.toBeInstanceOf(GatewayRequestError)
    expect(h.refetches()).toBe(1)
    await expect(
      h.organiser.updateShareAccess(SESSION, { grants: { users: [OTHER], roles: [], departments: [] } }),
    ).rejects.toBeInstanceOf(GatewayRequestError)
    expect(h.refetches()).toBe(1)
    h.dispose()
  })
})
