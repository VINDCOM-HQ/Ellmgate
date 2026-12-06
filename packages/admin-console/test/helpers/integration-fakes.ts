export const UUID_A = "a0000000-0000-1000-8000-000000000001"
export const UUID_B = "b0000000-0000-1000-8000-000000000002"
export const UUID_C = "c0000000-0000-1000-8000-000000000003"

export function encodeJwtPayload(payload: Record<string, unknown>): string {
  const header = btoa(JSON.stringify({ alg: "RS256", typ: "JWT" }))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "")
  const body = btoa(JSON.stringify(payload)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "")
  const sig = btoa("fake-signature").replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "")
  return `${header}.${body}.${sig}`
}

export function makeValidToken(overrides: Record<string, unknown> = {}): string {
  return encodeJwtPayload({
    iss: `https://login.microsoftonline.com/${UUID_A}/v2.0`,
    sub: "subject-id",
    aud: UUID_B,
    exp: Math.floor(Date.now() / 1000) + 3600,
    iat: Math.floor(Date.now() / 1000),
    oid: "user-oid-123",
    tid: UUID_A,
    preferred_username: "admin@example.com",
    groups: ["group-1"],
    ...overrides,
  })
}

export interface AuthContext {
  tenantId: string
  userId: string
  email: string
  roles: string[]
}

export function validateAuth(authorization: string | null, tenantId: string, clientId: string): AuthContext | null {
  if (!authorization?.startsWith("Bearer ")) return null
  const token = authorization.slice(7)
  try {
    const parts = token.split(".")
    if (parts.length !== 3) return null
    const payload = JSON.parse(atob(parts[1]!.replace(/-/g, "+").replace(/_/g, "/")))
    const expectedIssuer = `https://login.microsoftonline.com/${tenantId}/v2.0`
    if (payload.iss !== expectedIssuer) return null
    if (payload.aud !== clientId) return null
    if (!payload.exp || payload.exp * 1000 < Date.now()) return null
    if (!payload.oid) return null
    return {
      tenantId: payload.tid ?? tenantId,
      userId: payload.oid,
      email: payload.preferred_username ?? "",
      roles: payload.groups ?? [],
    }
  } catch {
    return null
  }
}

export function jsonResponse(data: unknown, init?: { status?: number; headers?: Record<string, string> }): Response {
  return new Response(JSON.stringify(data), {
    status: init?.status ?? 200,
    headers: { "Content-Type": "application/json", ...init?.headers },
  })
}

export type FakeRow = Record<string, unknown>

export async function parseJson<T = FakeRow>(res: Response): Promise<T> {
  return (await res.json()) as T
}
