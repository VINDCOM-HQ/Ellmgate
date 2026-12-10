import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import * as actualAuth from "#lib/server/auth.ts"
import * as actualLicence from "#lib/server/license-features.ts"
import * as actualDocSources from "#lib/server/assistant-doc-sources.ts"

const TENANT = "a1000000-0000-4000-8000-000000000001"
const SOURCE_ID = "b2000000-0000-4000-8000-000000000002"
const AUTH = { tenantId: TENANT, userId: "u", email: "admin@example.com", roles: [], session: null }
const RECORDED = { name: "Runbook", url: "https://wiki.example.com/runbook" }

const state = {
  mayChange: true,
  licensed: true,
  permissions: [] as string[],
  features: [] as string[],
  live: null as { name: string; url: string } | null,
  recreated: [] as Array<{ tenantId: string; id: string; input: Record<string, unknown> }>,
  recreateFailure: null as ApiError | null,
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

mock.module("#lib/server/assistant-doc-sources.ts", () => ({
  ...actualDocSources,
  lockedDocumentationSource: async () => state.live,
  recreateDocumentationSource: async (tenantId: string, id: string, input: Record<string, unknown>) => {
    if (state.recreateFailure) throw state.recreateFailure
    state.recreated.push({ tenantId, id, input })
    return { id, name: String(input.name), url: String(input.url), kind: "page" as const }
  },
}))

const { assistantRestoreTargets } = await import("./assistant")

function docSourceTarget() {
  const found = assistantRestoreTargets.find((entry) => entry.resource === "assistant_doc_source")
  if (!found) throw new Error("no assistant_doc_source target")
  return found
}

function input(values: Record<string, unknown>, current: object | null) {
  return {
    actor: AUTH,
    request: new Request("http://localhost/api/v1/console-changes/x/restorations", { method: "POST" }),
    resourceKey: SOURCE_ID,
    values,
    current,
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
  state.mayChange = true
  state.licensed = true
  state.permissions = []
  state.features = []
  state.live = null
  state.recreated = []
  state.recreateFailure = null
})

describe("assistant documentation source restore target", () => {
  it("restores only the name and url and recreates a removed page", () => {
    const target = docSourceTarget()
    expect([...target.fields]).toEqual(["name", "url"])
    expect(target.secretFields).toEqual([])
    expect(target.recreate).toBe(true)
  })

  it("authorises with the edit routes' permission and licence", async () => {
    const auth = await docSourceTarget().authorize(new Request("http://localhost/x", { method: "POST" }), SOURCE_ID)
    expect(auth.tenantId).toBe(TENANT)
    expect(state.permissions).toEqual(["manage_platform"])
    expect(state.features).toEqual(["consoleAssistant"])
  })

  it("refuses a caller without the permission or the licence", async () => {
    state.mayChange = false
    expect((await refusal(docSourceTarget().authorize(new Request("http://localhost/x"), SOURCE_ID))).status).toBe(403)
    state.mayChange = true
    state.licensed = false
    expect((await refusal(docSourceTarget().authorize(new Request("http://localhost/x"), SOURCE_ID))).code).toBe(
      "license_required",
    )
  })

  it("recreates a removed page under its recorded id through the validated store", async () => {
    const applied = await docSourceTarget().apply(input(RECORDED, null))
    expect(state.recreated).toEqual([{ tenantId: TENANT, id: SOURCE_ID, input: RECORDED }])
    expect(applied).toEqual({ before: null, after: RECORDED })
  })

  it("answers restore_invalid when the store refuses the recorded page", async () => {
    state.recreateFailure = new ApiError(400, "That address is not allowed.", "invalid_doc_source")
    expect(await refusal(docSourceTarget().apply(input(RECORDED, null)))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
    state.recreateFailure = new ApiError(409, "Remove a page before adding another.", "doc_source_limit")
    expect(await refusal(docSourceTarget().apply(input(RECORDED, null)))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
  })

  it("refuses recorded values that no longer pass validation", async () => {
    const refused = await refusal(docSourceTarget().apply(input({ name: "", url: RECORDED.url }, null)))
    expect(refused).toEqual({ status: 409, code: "restore_invalid" })
    expect(state.recreated).toEqual([])
  })

  it("leaves a listed page unchanged when it already holds the recorded values", async () => {
    state.live = RECORDED
    const applied = await docSourceTarget().apply(input(RECORDED, RECORDED))
    expect(applied).toEqual({ before: RECORDED, after: RECORDED })
    expect(state.recreated).toEqual([])
  })

  it("never edits a listed page in place", async () => {
    state.live = { name: "Other", url: RECORDED.url }
    expect(await refusal(docSourceTarget().apply(input(RECORDED, state.live)))).toEqual({
      status: 409,
      code: "restore_invalid",
    })
  })

  it("refuses when the page disappeared after it was read", async () => {
    expect(await refusal(docSourceTarget().apply(input(RECORDED, RECORDED)))).toEqual({
      status: 409,
      code: "changed_since",
    })
  })
})
