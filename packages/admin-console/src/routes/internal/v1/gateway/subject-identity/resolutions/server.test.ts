import { errorResponse as houseErrorResponse } from "@vindcom/platform-core/http/error-body"
import { beforeEach, describe, expect, it, mock } from "bun:test"
import { z } from "zod"

const TENANT = "a0000000-0000-1000-8000-000000000001"
const SERVICE_TOKEN = "gateway-service-token"

type Resolution =
  | { ok: true; subjectId: string; matchedOn: "user_id" | "idp_user_id" | "entra_object_id"; enabled: boolean }
  | { ok: false; reason: "unresolved" | "invalid_external_subject" }

let editionInstalled = true
let resolution: Resolution
let moduleLoads = 0
let resolveCalls: { tenantId: string; externalSubjectId: string }[] = []

class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message)
  }
}

class EnterpriseEditionRequired extends ApiError {
  constructor() {
    super(403, "This feature requires the Enterprise edition of Ellmgate.", "license_required")
  }
}

mock.module("#lib/server/gateway-auth.ts", () => ({
  requireGatewayService: (request: Request) => {
    if (request.headers.get("authorization") !== `Bearer ${SERVICE_TOKEN}`) {
      throw new ApiError(401, "Authentication failed")
    }
  },
}))

mock.module("#lib/server/gateway-tenant.ts", () => ({
  gatewayDeploymentTenantId: async () => TENANT,
}))

mock.module("#lib/server/api-utils.ts", () => ({
  apiErrorResponse: houseErrorResponse,
  ApiError,
  parseBody: async (request: Request, schema: z.ZodType) => {
    const parsed = schema.safeParse(await request.json())
    if (!parsed.success) throw new ApiError(400, "Invalid request body")
    return parsed.data
  },
  parseInput: (schema: z.ZodType, raw: unknown) => {
    const parsed = schema.safeParse(raw)
    if (!parsed.success) throw new ApiError(400, "Invalid input")
    return parsed.data
  },
  handleError: (e: unknown) => {
    const status = e instanceof ApiError ? e.status : 500
    const code = e instanceof ApiError ? e.code : undefined
    const message = e instanceof Error ? e.message : "error"
    return new Response(JSON.stringify({ error: { code: code ?? "internal_error", message, status } }), {
      status,
      headers: { "content-type": "application/json" },
    })
  },
}))

mock.module("#lib/server/enterprise-loader.ts", () => ({
  loadConsoleExtensions: async () => {
    moduleLoads += 1
    if (!editionInstalled) throw new EnterpriseEditionRequired()
    return {
      resolveSubjectIdentity: async (input: { tenantId: string; externalSubjectId: string }) => {
        resolveCalls = [...resolveCalls, input]
        return resolution
      },
    }
  },
}))

const { POST } = await import("./+server")

function call(body: unknown, token: string | null = SERVICE_TOKEN): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" }
  if (token) headers.authorization = `Bearer ${token}`
  const request = new Request(`http://localhost/internal/v1/gateway/subject-identity/resolutions`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  })
  return POST({ request, params: { tenantId: TENANT } } as never)
}

describe("POST /internal/v1/gateway/subject-identity/resolutions", () => {
  beforeEach(() => {
    editionInstalled = true
    resolution = {
      ok: true,
      subjectId: "c1111111-1111-4111-8111-111111111111",
      matchedOn: "entra_object_id",
      enabled: true,
    }
    moduleLoads = 0
    resolveCalls = []
  })

  it("returns only the canonical subject id, the match kind and the enabled flag", async () => {
    const res = await call({ externalSubjectId: "oid-1" })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      data: { subjectId: "c1111111-1111-4111-8111-111111111111", matchedOn: "entra_object_id", enabled: true },
    })
    expect(resolveCalls).toEqual([{ tenantId: TENANT, externalSubjectId: "oid-1" }])
  })

  it("answers 404 when the identity does not resolve to exactly one user", async () => {
    resolution = { ok: false, reason: "unresolved" }
    const res = await call({ externalSubjectId: "unknown" })
    expect(res.status).toBe(404)
    const body = (await res.json()) as { error: { code: string; message: string; status: number } }
    expect(body.error.code).toBe("subject_identity_unresolved")
    expect(body.error.status).toBe(404)
    expect(body.error.message).toBe("The subject identity could not be resolved")
  })

  it("fails closed with license_required when the Enterprise extension module is absent", async () => {
    editionInstalled = false
    const res = await call({ externalSubjectId: "oid-1" })
    expect(res.status).toBe(403)
    const body = (await res.json()) as { error: { code: string; message: string } }
    expect(body.error.code).toBe("license_required")
    expect(body.error.message).not.toMatch(/node_modules|[\\/]src[\\/]|ee[\\/]|@vindcom/i)
    expect(resolveCalls).toEqual([])
  })

  it("refuses a caller without the gateway service token before touching the Enterprise module", async () => {
    editionInstalled = false
    const res = await call({ externalSubjectId: "oid-1" }, null)
    expect(res.status).toBe(401)
    expect(((await res.json()) as { error: { code: string } }).error.code).not.toBe("license_required")
    expect(moduleLoads).toBe(0)
  })

  it("rejects bodies outside the strict contract before resolving", async () => {
    for (const body of [{}, { externalSubjectId: "" }, { externalSubjectId: "x", tenantId: "forged" }]) {
      const res = await call(body)
      expect(res.status).toBe(400)
    }
    expect(resolveCalls).toEqual([])
  })
})
