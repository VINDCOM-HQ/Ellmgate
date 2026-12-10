import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import type { ConsoleChangeHistory } from "@vindcom/platform-core/enterprise-contracts/console-change-history"
import type { ConsoleChangeRestore } from "@vindcom/platform-core/enterprise-contracts/console-change-restore"
import * as actualDepartmentAuth from "#lib/server/department-auth.ts"
import * as actualLicence from "#lib/server/license-features.ts"

const TENANT = "a1000000-0000-4000-8000-000000000001"
const CHANGE = "c1000000-0000-4000-8000-00000000000c"
const HEAD = "c1000000-0000-4000-8000-00000000000d"

const state = {
  signedIn: true,
  auditReader: true,
  licensed: true,
  historyEdition: true,
  restoreEdition: true,
  restoreError: null as Error | null,
  requests: [] as ConsoleChangeRestore.RestoreRequest[],
  hosts: [] as unknown[],
}

const AUTH = { tenantId: TENANT, userId: "u", email: "admin@example.com", roles: [], session: null }

function refusal(status: number, code: string): ApiError {
  return new ApiError(status, code, code)
}

mock.module("#lib/server/department-auth.ts", () => ({
  ...actualDepartmentAuth,
  requireAnyPermission: async () => {
    if (!state.signedIn) throw refusal(401, "unauthorized")
    if (!state.auditReader) throw refusal(403, "forbidden")
    return AUTH
  },
}))

mock.module("#lib/server/license-features.ts", () => ({
  ...actualLicence,
  requireLicenseFeature: async () => {
    if (!state.licensed) throw refusal(403, "license_required")
    return { features: {} }
  },
}))

const historyHost: ConsoleChangeHistory.Host = {
  logger: { error: () => {}, warn: () => {}, info: () => {} },
  auditRow: async () => null,
}

const historyModule: ConsoleChangeHistory.Module = {
  digest: async () => "d".repeat(64),
  record: async () => undefined,
  history: async () => ({ versions: [], headId: HEAD }),
  version: async () => null,
  headId: async () => HEAD,
  planRestore: async () => {
    throw refusal(500, "unexpected")
  },
  valuesFor: async () => new Map(),
}

const restoreModule: ConsoleChangeRestore.Module = {
  restoreVersion: async (host, request) => {
    state.hosts.push(host)
    state.requests.push(request)
    if (state.restoreError) throw state.restoreError
    return { restoredFrom: request.auditId, fields: ["retentionDays"], kept: ["digestTokens"] }
  },
  versionStatus: () => ({ restorable: true, restoreReason: null }),
  notRestorableResources: () => ({}),
}

mock.module("#lib/server/enterprise/loaders/console-change-history.ts", () => ({
  loadConsoleChangeHistory: async () => {
    if (!state.historyEdition) throw refusal(403, "license_required")
    return historyModule
  },
  loadOptionalConsoleChangeHistory: async () => null,
}))

mock.module("#lib/server/enterprise/loaders/console-change-restore.ts", () => ({
  loadConsoleChangeRestore: async () => {
    if (!state.restoreEdition) throw refusal(403, "license_required")
    return restoreModule
  },
}))

mock.module("#lib/server/enterprise/hosts/console-change-host.ts", () => ({
  createConsoleChangeHost: () => historyHost,
}))

const restoreHost = { marker: "restore-host" }

mock.module("#lib/server/enterprise/hosts/console-change-restore-host.ts", () => ({
  createConsoleChangeRestoreHost: (history: ConsoleChangeHistory.Host) => ({ ...restoreHost, history }),
}))

const { POST } = await import("./+server")

function restore(body: unknown, id = CHANGE) {
  const request = new Request(`http://localhost/api/v1/console-changes/${id}/restorations`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  return POST({ request, params: { id } } as Parameters<typeof POST>[0])
}

const VALID = { confirm: true, expectedHeadId: HEAD }

beforeEach(() => {
  Object.assign(state, {
    signedIn: true,
    auditReader: true,
    licensed: true,
    historyEdition: true,
    restoreEdition: true,
    restoreError: null,
    requests: [],
    hosts: [],
  })
})

describe("POST /api/v1/console-changes/{id}/restorations", () => {
  it("hands the restore to the Enterprise module with the console host and the reader's tenant", async () => {
    const response = await restore(VALID)
    expect(response.status).toBe(200)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    expect(await response.json()).toEqual({ data: { restoredFrom: CHANGE, fields: ["retentionDays"], kept: ["digestTokens"] } })
    expect(state.requests).toHaveLength(1)
    expect(state.requests[0]).toMatchObject({ tenantId: TENANT, auditId: CHANGE, expectedHeadId: HEAD })
    expect(state.hosts[0]).toEqual({ ...restoreHost, history: historyHost })
  })

  it("answers the module's refusal unchanged", async () => {
    state.restoreError = new ApiError(409, "The setting changed outside this history", "changed_since", {
      details: { fields: ["retentionDays"] },
    })
    const response = await restore(VALID)
    expect(response.status).toBe(409)
    expect((await response.json()).error).toMatchObject({ code: "changed_since" })
  })

  it.each([
    ["signed out", { signedIn: false }, 401],
    ["no audit reader permission", { auditReader: false }, 403],
    ["no licence", { licensed: false }, 403],
    ["no Enterprise history package", { historyEdition: false }, 403],
    ["no Enterprise restore package", { restoreEdition: false }, 403],
  ])("refuses when %s and never reaches the restore", async (_label, override, status) => {
    Object.assign(state, override)
    expect((await restore(VALID)).status).toBe(status)
    expect(state.requests).toEqual([])
  })

  it("requires explicit confirmation and the history head the caller saw", async () => {
    expect((await restore({ expectedHeadId: HEAD })).status).toBe(400)
    expect((await restore({ confirm: false, expectedHeadId: HEAD })).status).toBe(400)
    expect((await restore({ ...VALID, extra: 1 })).status).toBe(400)
    expect((await restore({ confirm: true, expectedHeadId: "not-a-uuid" })).status).toBe(400)
    expect(state.requests).toEqual([])
  })

  it("answers 400 for a malformed id", async () => {
    expect((await restore(VALID, "not-a-uuid")).status).toBe(400)
    expect(state.requests).toEqual([])
  })
})
