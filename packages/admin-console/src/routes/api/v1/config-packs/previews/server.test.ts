import { beforeEach, describe, expect, it, mock } from "bun:test"
import { ApiError } from "#lib/server/api-utils.ts"
import * as actualConfigPack from "#lib/server/config-pack.ts"
import {
  CSRF_TOKEN,
  TENANT,
  buildRequest,
  harness,
  installRouteMocks,
  resetHarness,
} from "../../../../../../test/helpers/agents-md-route-harness"

installRouteMocks()

const requiredPermissions: Array<string | readonly string[]> = []

mock.module("#lib/server/auth.ts", () => ({
  requireRole: async (request: Request, permission: string | readonly string[]) => {
    requiredPermissions.push(permission)
    if (harness.authMode === "unauthenticated") throw new ApiError(401, "Unauthorized")
    if (request.headers.get("x-csrf-token") !== CSRF_TOKEN) throw new ApiError(403, "CSRF validation failed")
    if (harness.authMode === "member") throw new ApiError(403, "Forbidden")
    return { tenantId: TENANT, userId: "admin-subject", email: "admin@example.test", roles: [], session: null }
  },
}))

const memoryReads: string[] = []

mock.module("#lib/server/memory-config-store.ts", () => ({
  loadMemoryConfig: async (tenantId: string) => {
    memoryReads.push(tenantId)
    return null
  },
}))

let previewRefusal: Error | null = null

mock.module("#lib/server/config-pack.ts", () => ({
  ...actualConfigPack,
  previewPack: () => {
    if (previewRefusal) throw previewRefusal
    return { sections: [], warnings: [] }
  },
}))

const { POST } = await import("./+server")

const PATH = "/api/v1/config-packs/previews"

function post(body: unknown, options: { csrf?: boolean } = {}) {
  return POST({ request: buildRequest(PATH, "POST", body, options) } as never)
}

beforeEach(() => {
  resetHarness()
  memoryReads.length = 0
  requiredPermissions.length = 0
  previewRefusal = null
})

describe("POST /api/v1/config-packs/previews", () => {
  it("refuses unauthenticated and CSRF-less requests", async () => {
    harness.authMode = "unauthenticated"
    expect((await post({ yaml: "version: 1" })).status).toBe(401)
    harness.authMode = "admin"
    expect((await post({ yaml: "version: 1" }, { csrf: false })).status).toBe(403)
    expect(memoryReads).toEqual([])
  })

  it("refuses a caller without manage_platform before reading anything", async () => {
    harness.authMode = "member"
    expect((await post({ yaml: "version: 1" })).status).toBe(403)
    expect(requiredPermissions).toEqual(["manage_platform"])
    expect(memoryReads).toEqual([])
  })

  it.each([
    ["an empty pack", { yaml: "" }],
    ["a missing pack", {}],
    ["an unknown field", { yaml: "version: 1", tenantId: "99990000-0000-4000-8000-000000000009" }],
  ])("rejects %s with 400", async (_label, body) => {
    expect((await post(body)).status).toBe(400)
    expect(memoryReads).toEqual([])
  })

  it("previews against the caller's tenant only and writes nothing", async () => {
    const response = await post({ yaml: "version: 1" })
    expect(response.status).toBe(200)
    expect((await response.json()).data).toEqual({ sections: [], warnings: [] })
    expect(memoryReads).toEqual([TENANT])
    expect(harness.published).toEqual([])
    expect(harness.audits).toEqual([])
  })
})

describe("config pack preview refusals carry their own codes and fixed text", () => {
  it.each([
    [new actualConfigPack.InvalidConfigPackYamlError(), 400, "config_pack_invalid_yaml"],
    [new actualConfigPack.UnsupportedConfigPackVersionError(), 422, "config_pack_version_unsupported"],
    [new actualConfigPack.InvalidConfigPackFormatError(), 422, "config_pack_invalid_format"],
  ])("answers %p with its own code", async (refusal, status, code) => {
    previewRefusal = refusal
    const response = await post({ yaml: "version: 1" })
    expect(response.status).toBe(status)
    const body = (await response.json()) as { error: { code: string } }
    expect(body.error.code).toBe(code)
  })
})
