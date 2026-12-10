import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualLicence from "#lib/server/license-features.ts"
import * as actualWebSearch from "#lib/server/web-search-policy-store.ts"
import * as actualMemory from "#lib/server/memory-config-store.ts"
import * as actualActor from "#lib/server/actor-user.ts"
import * as actualCanaryEmail from "#lib/server/canary-email-recipients.ts"

const TENANT = "a1000000-0000-4000-8000-000000000001"
const AUTH = { tenantId: TENANT, userId: "u", email: "admin@example.com", roles: [], session: null }

const state = {
  mayChange: true,
  licensed: true,
  permissions: [] as string[],
  features: [] as string[],
  webSearchSaves: [] as Array<Record<string, unknown>>,
  memorySaves: [] as Array<{ update: Record<string, unknown>; confirmed: boolean }>,
  canaryUpdates: [] as Array<Record<string, unknown>>,
  verdicts: [] as Array<Record<string, unknown>>,
  moduleCalls: 0,
  currentReason: "kept justification" as string | undefined,
}

mock.module("#lib/server/auth.ts", () => ({
  ...actualAuth,
  requireRole: async (_request: Request, permission: string) => {
    state.permissions.push(permission)
    if (!state.mayChange) throw new ApiError(403, "forbidden", "forbidden")
    return AUTH
  },
}))

mock.module("#lib/server/license-features.ts", () => ({
  ...actualLicence,
  requireLicenseFeature: async (_tenantId: string, feature: string) => {
    state.features.push(feature)
    if (!state.licensed) throw new ApiError(403, "license_required", "license_required")
    return { features: {} }
  },
}))

mock.module("#lib/server/web-search-policy-store.ts", () => ({
  ...actualWebSearch,
  saveWebSearchPolicy: async (_tenantId: string, precondition: unknown, patch: Record<string, unknown>) => {
    state.webSearchSaves.push({ precondition, patch })
    return {
      view: { ...actualWebSearch.DEFAULT_WEB_SEARCH_POLICY_VIEW, ...patch },
      etag: "e",
      rowId: "r",
      previous: actualWebSearch.DEFAULT_WEB_SEARCH_POLICY_VIEW,
    }
  },
}))

mock.module("#lib/server/memory-config-store.ts", () => ({
  ...actualMemory,
  saveMemoryConfig: async (
    _tenantId: string,
    update: Record<string, unknown>,
    options: { gatewayRetentionConfirmed: boolean },
  ) => {
    state.memorySaves.push({ update, confirmed: options.gatewayRetentionConfirmed })
    return { before: actualMemory.MEMORY_CONFIG_DEFAULTS, after: actualMemory.MEMORY_CONFIG_DEFAULTS, created: false }
  },
}))

mock.module("#lib/server/actor-user.ts", () => ({
  ...actualActor,
  resolveActorUserId: async () => null,
}))

mock.module("#lib/server/canary-email-recipients.ts", () => ({
  ...actualCanaryEmail,
  assertCanaryEmailUpdate: async () => undefined,
}))

const CANARY_INFO = {
  rotationDays: 30,
  watchDays: 60,
  webhook: { enabled: true, url: "https://hooks.example.com/x", secretConfigured: true, secretRotatedAt: null },
  email: { enabled: false, recipientUserIds: [] },
}

mock.module("#lib/server/enterprise/loaders/security-policies.ts", () => ({
  loadSecurityPolicies: async () => ({
    canarySettings: async () => CANARY_INFO,
    updateCanarySettings: async (_tenantId: string, update: Record<string, unknown>) => {
      state.canaryUpdates.push(update)
      return { before: CANARY_INFO, after: { ...CANARY_INFO, ...update } }
    },
  }),
}))

mock.module("#lib/server/enterprise/loaders/shadow-ai.ts", () => ({
  loadShadowAi: async () => ({
    listVerdicts: async () =>
      state.currentReason === undefined
        ? []
        : [{ catalogueId: "app.example.chat", decision: "approved", reason: state.currentReason, updatedAt: "2026-12-09T00:00:00.000Z" }],
    setVerdict: async (input: Record<string, unknown>) => {
      state.verdicts.push(input)
      return { catalogueId: input.catalogueId, decision: input.decision, updatedAt: "2026-12-09T00:00:00.000Z" }
    },
  }),
}))

mock.module("#lib/server/enterprise/loaders/observability-console.ts", () => ({
  requireObservabilityConsole: async () => {
    state.moduleCalls += 1
    return { retentionPolicy: { save: async () => Response.json({ data: {} }) } }
  },
}))

const { settingsRestoreTargets } = await import("./settings")

function target(resource: string) {
  const found = settingsRestoreTargets.find((entry) => entry.resource === resource)
  if (!found) throw new Error(`no target ${resource}`)
  return found
}

function input(values: Record<string, unknown>, resourceKey = "") {
  return {
    actor: AUTH,
    request: new Request("http://localhost/api/v1/console-changes/x/restorations", { method: "POST" }),
    resourceKey,
    values,
    current: null,
  }
}

async function refusal(promise: Promise<unknown>): Promise<{ status: number; code: string | undefined }> {
  try {
    await promise
    return { status: 0, code: undefined }
  } catch (error) {
    const failure = error as { status?: number; code?: string }
    return { status: failure.status ?? -1, code: failure.code }
  }
}

beforeEach(() => {
  Object.assign(state, {
    mayChange: true,
    licensed: true,
    permissions: [],
    features: [],
    webSearchSaves: [],
    memorySaves: [],
    canaryUpdates: [],
    verdicts: [],
    moduleCalls: 0,
    currentReason: "kept justification",
  })
})

describe("settings restore targets", () => {
  it("restores the web access policy through its store without a version precondition", async () => {
    const applied = await target("web_search_policy").apply(input({ mode: "allowlist", allowedDomains: ["example.com"] }))
    expect(state.webSearchSaves).toEqual([
      { precondition: { kind: "any" }, patch: { mode: "allowlist", allowedDomains: ["example.com"] } },
    ])
    expect(applied.after).toMatchObject({ mode: "allowlist", allowedDomains: ["example.com"] })
  })

  it("refuses recorded values the current schema rejects and writes nothing", async () => {
    expect(await refusal(target("web_search_policy").apply(input({ mode: "everything" })))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
    expect(await refusal(target("memory").apply(input({ compactionThresholdPercent: 5 })))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
    expect(await refusal(target("observability_retention").apply(input({ applicationLogDays: -1 })))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
    expect(state.webSearchSaves).toEqual([])
    expect(state.memorySaves).toEqual([])
    expect(state.moduleCalls).toBe(0)
  })

  it("never confirms a gateway retention change on the administrator's behalf", async () => {
    await target("memory").apply(input({ gatewaySessionRetentionDays: 7 }))
    expect(state.memorySaves).toEqual([{ update: { gatewaySessionRetentionDays: 7 }, confirmed: false }])
  })

  it("keeps the canary webhook and recipients and restores only the timing", async () => {
    const canary = target("canary_settings")
    expect(canary.secretFields).toEqual(["webhook"])
    expect(canary.fields).not.toContain("webhook")
    expect(canary.fields).not.toContain("email")
    await canary.apply(input({ rotationDays: 14, watchDays: 30, webhook: "[MASKED]" }))
    expect(state.canaryUpdates).toEqual([{ rotationDays: 14, watchDays: 30 }])
  })

  it("restores a verdict decision and keeps the current reason, which is never recorded", async () => {
    await target("shadow_ai_verdict").apply(input({ decision: "unapproved" }, "app.example.chat"))
    expect(state.verdicts).toEqual([
      { tenantId: TENANT, userId: null, catalogueId: "app.example.chat", decision: "unapproved", reason: "kept justification" },
    ])
    expect(target("shadow_ai_verdict").recreate).toBe(true)
  })

  it("refuses a config list version that names no list or holds entries the list rejects", async () => {
    expect(await refusal(target("config-lists").apply(input({ entries: ["a"] }, "unknown")))).toEqual({
      status: 409,
      code: "restore_unsupported",
    })
    expect(await refusal(target("config-lists").apply(input({ entries: [""] }, "plugin")))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
  })

  it("authorizes with the edit route's permission and licence", async () => {
    const request = new Request("http://localhost/api/v1/console-changes/x/restorations", { method: "POST" })
    await target("advisor_config").authorize(request, "")
    await target("canary_settings").authorize(request, "")
    await target("shadow_ai_verdict").authorize(request, "app.example.chat")
    await target("web_search_policy").authorize(request, "")
    await target("memory").authorize(request, "")
    expect(state.permissions).toEqual(["manage_security", "manage_security", "manage_security", "manage_ai", "manage_ai"])
    expect(state.features).toEqual(["advisor", "basicSecretScanning", "shadowAi"])
  })

  it("answers 403 when the caller may not change the setting or the licence is missing", async () => {
    const request = new Request("http://localhost/api/v1/console-changes/x/restorations", { method: "POST" })
    state.mayChange = false
    expect(await refusal(target("web_search_policy").authorize(request, ""))).toEqual({ status: 403, code: "forbidden" })
    state.mayChange = true
    state.licensed = false
    expect(await refusal(target("canary_settings").authorize(request, ""))).toEqual({
      status: 403,
      code: "license_required",
    })
  })

  it("declares no secret as a restorable field", () => {
    const leaking = settingsRestoreTargets.filter((entry) => entry.fields.some((field) => entry.secretFields.includes(field)))
    expect(leaking).toEqual([])
  })
})
