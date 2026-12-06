import { describe, it, expect, mock, beforeEach } from "bun:test"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { GatewayIdentityApi } from "@vindcom/platform-core/internal-api/gateway-identity"

const SERVICE_TOKEN = "gateway-service-token"
const KEY = "0b6f3c1e-2d4a-4f5b-8c7d-9e0f1a2b3c4d"
const HASH = "a".repeat(64)

type Rotated = {
  row: { id: string; rotatedAt: Date | null; previousTokenExpiresAt: Date | null }
  plaintextToken: string
  replayed: boolean
}

const mockRotate = mock(
  async (_input: Record<string, unknown>): Promise<Rotated> => ({
    row: { id: "key-1", rotatedAt: new Date("2026-11-17T01:30:00Z"), previousTokenExpiresAt: null },
    plaintextToken: "igk_new",
    replayed: false,
  }),
)
const mockAudit = mock(async () => {})

mock.module("#runtime-env", () => ({ env: () => ({ GATEWAY_TO_CONSOLE_TOKEN: SERVICE_TOKEN }) }))
mock.module("#lib/server/audit.ts", () => ({ auditLog: mockAudit }))
mock.module("#lib/server/integration-access-key.ts", () => ({
  resolveConfiguredIntegrationTenantId: async () => "tenant-1",
  rotateIntegrationKeyTokenByCurrentHash: mockRotate,
}))

const { POST } = await import("./+server")

function call(
  body: unknown,
  options: { readonly auth?: string | null; readonly key?: string | null } = {},
): Promise<Response> {
  const headers = new Headers({ "Content-Type": "application/json" })
  const auth = options.auth === undefined ? `Bearer ${SERVICE_TOKEN}` : options.auth
  if (auth !== null) headers.set("Authorization", auth)
  const key = options.key === undefined ? KEY : options.key
  if (key !== null) headers.set("Idempotency-Key", key)
  const request = new Request("http://console.test/internal/v1/gateway/integration-access-key-rotations", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  })
  return POST({ request } as never) as Promise<Response>
}

describe("POST /internal/v1/gateway/integration-access-key-rotations", () => {
  beforeEach(() => {
    mockRotate.mockClear()
    mockAudit.mockClear()
  })

  it("answers 401 without the gateway service credential or with a wrong one", async () => {
    for (const auth of [null, "Bearer wrong", "Basic abc"]) {
      const response = await call({ tokenHash: HASH, overlapSeconds: 60 }, { auth })
      expect(response.status).toBe(401)
    }
    expect(mockRotate).not.toHaveBeenCalled()
  })

  it("answers 400 for a missing or malformed Idempotency-Key", async () => {
    for (const key of [null, "short", "has spaces in it, quite long"]) {
      const response = await call({ tokenHash: HASH, overlapSeconds: 60 }, { key })
      expect(response.status).toBe(400)
    }
    expect(mockRotate).not.toHaveBeenCalled()
  })

  it("answers 400 for an invalid body, an unknown field or a body request id", async () => {
    for (const body of [
      { tokenHash: "short", overlapSeconds: 60 },
      { tokenHash: HASH, overlapSeconds: -1 },
      { tokenHash: HASH, overlapSeconds: 60, requestId: KEY },
      { tokenHash: HASH, overlapSeconds: 60, tenantId: "tenant-2" },
    ]) {
      const response = await call(body)
      expect(response.status).toBe(400)
      expect((await response.json()).error.code).toBe("invalid_request")
    }
    expect(mockRotate).not.toHaveBeenCalled()
  })

  it("answers 404 for an unknown or foreign key hash", async () => {
    mockRotate.mockImplementationOnce(async () => {
      throw new ApiError(404, "integration access key not found", "not_found")
    })
    const response = await call({ tokenHash: HASH, overlapSeconds: 60 })
    expect(response.status).toBe(404)
    expect(mockRotate.mock.calls[0]?.[0]).toMatchObject({ tenantId: "tenant-1", tokenHash: HASH })
    expect(mockAudit).not.toHaveBeenCalled()
  })

  it("rotates once with 201 and a Location, and audits the rotation", async () => {
    const response = await call({ tokenHash: HASH, overlapSeconds: 60 })
    expect(response.status).toBe(201)
    expect(response.headers.get("location")).toBe("/api/v1/integration-access-keys/key-1")
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(GatewayIdentityApi.SelfRotateResponse.parse(await response.json()).data.plaintextToken).toBe("igk_new")
    expect(mockRotate.mock.calls[0]?.[0]).toEqual({
      tenantId: "tenant-1",
      idempotencyKey: KEY,
      tokenHash: HASH,
      overlapSeconds: 60,
    })
    expect(mockAudit).toHaveBeenCalledTimes(1)
  })

  it("answers a replay with 200 and the original token without auditing again", async () => {
    mockRotate.mockImplementationOnce(async () => ({
      row: { id: "key-1", rotatedAt: null, previousTokenExpiresAt: null },
      plaintextToken: "igk_new",
      replayed: true,
    }))
    const response = await call({ tokenHash: HASH, overlapSeconds: 60 })
    expect(response.status).toBe(200)
    expect((await response.json()).data.plaintextToken).toBe("igk_new")
    expect(mockAudit).not.toHaveBeenCalled()
  })

  it("answers 409 idempotency_key_reused when the key comes back with a different body", async () => {
    mockRotate.mockImplementationOnce(async () => {
      throw new ApiError(
        409,
        "This Idempotency-Key was already used for a different rotation",
        "idempotency_key_reused",
      )
    })
    const response = await call({ tokenHash: HASH, overlapSeconds: 120 })
    expect(response.status).toBe(409)
    expect(response.headers.get("x-ellmgate-error-code")).toBe("idempotency_key_reused")
  })
})
