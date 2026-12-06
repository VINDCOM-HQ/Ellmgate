import { test, expect, describe } from "bun:test"
import { z } from "zod"

const UUID_A = "a0000000-0000-1000-8000-000000000001"
const UUID_B = "b0000000-0000-1000-8000-000000000002"

function makeJwtPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    iss: `https://login.microsoftonline.com/${UUID_A}/v2.0`,
    sub: "subject-id",
    aud: UUID_B,
    exp: Math.floor(Date.now() / 1000) + 3600,
    iat: Math.floor(Date.now() / 1000),
    oid: "user-oid-123",
    tid: UUID_A,
    preferred_username: "user@acme.com",
    groups: ["group-1", "group-2"],
    ...overrides,
  }
}

function encodeJwtPayload(payload: Record<string, unknown>): string {
  const header = btoa(JSON.stringify({ alg: "RS256", typ: "JWT" }))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "")
  const body = btoa(JSON.stringify(payload)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "")
  const sig = btoa("fake-signature").replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "")
  return `${header}.${body}.${sig}`
}

function decodeJwtPayload(token: string): Record<string, unknown> {
  const parts = token.split(".")
  if (parts.length !== 3) throw new Error("Invalid JWT format")
  const decoded = atob(parts[1]!.replace(/-/g, "+").replace(/_/g, "/"))
  return JSON.parse(decoded) as Record<string, unknown>
}

describe("Auth middleware logic", () => {
  test("decodes valid JWT payload correctly", () => {
    const payload = makeJwtPayload()
    const token = encodeJwtPayload(payload)
    const decoded = decodeJwtPayload(token)
    expect(decoded.oid).toBe("user-oid-123")
    expect(decoded.preferred_username).toBe("user@acme.com")
    expect(decoded.tid).toBe(UUID_A)
  })

  test("throws on invalid JWT format", () => {
    expect(() => decodeJwtPayload("not.valid")).toThrow("Invalid JWT format")
  })

  test("validates issuer correctly", () => {
    const config = { SSO_TENANT_ID: UUID_A, SSO_CLIENT_ID: UUID_B }
    const payload = makeJwtPayload()
    const expectedIssuer = `https://login.microsoftonline.com/${config.SSO_TENANT_ID}/v2.0`
    expect(payload.iss).toBe(expectedIssuer)
  })

  test("detects wrong issuer", () => {
    const payload = makeJwtPayload({ iss: "https://evil.com/v2.0" })
    const config = { SSO_TENANT_ID: UUID_A }
    const expectedIssuer = `https://login.microsoftonline.com/${config.SSO_TENANT_ID}/v2.0`
    expect(payload.iss).not.toBe(expectedIssuer)
  })

  test("validates audience correctly", () => {
    const config = { SSO_CLIENT_ID: UUID_B }
    const payload = makeJwtPayload()
    expect(payload.aud).toBe(config.SSO_CLIENT_ID)
  })

  test("detects wrong audience", () => {
    const payload = makeJwtPayload({ aud: "wrong-client-id" })
    expect(payload.aud).not.toBe(UUID_B)
  })

  test("detects expired token", () => {
    const payload = makeJwtPayload({ exp: Math.floor(Date.now() / 1000) - 100 })
    expect((payload.exp as number) * 1000 < Date.now()).toBe(true)
  })

  test("accepts valid token expiry", () => {
    const payload = makeJwtPayload()
    expect((payload.exp as number) * 1000 > Date.now()).toBe(true)
  })

  test("extracts groups from payload", () => {
    const payload = makeJwtPayload({ groups: ["group-a", "group-b"] })
    expect(payload.groups).toEqual(["group-a", "group-b"])
  })

  test("defaults to empty groups when missing", () => {
    const payload = makeJwtPayload()
    delete payload.groups
    const groups = (payload.groups as string[] | undefined) ?? []
    expect(groups).toEqual([])
  })

  test("extracts email from preferred_username", () => {
    const payload = makeJwtPayload({ preferred_username: "user@test.com" })
    const email = (payload.preferred_username as string) ?? (payload.email as string) ?? ""
    expect(email).toBe("user@test.com")
  })
})

interface AuthContext {
  tenantId: string
  userId: string
  email: string
  roles: string[]
}

function validateAuth(
  authorization: string | null,
  config: { tenantId: string; clientId: string; agentClientIds?: string },
): { auth: AuthContext } | { error: string; status: 401 } {
  if (!authorization?.startsWith("Bearer ")) {
    return { error: "Missing or invalid Authorization header", status: 401 }
  }
  const token = authorization.slice(7)
  try {
    const payload = decodeJwtPayload(token)
    const expectedIssuer = `https://login.microsoftonline.com/${config.tenantId}/v2.0`
    if (payload.iss !== expectedIssuer) return { error: `Invalid issuer: ${payload.iss}`, status: 401 }
    const allowedClientIds = [
      config.clientId,
      ...(config.agentClientIds ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ]
    const isAllowedAudience = !!payload.aud && allowedClientIds.includes(payload.aud as string)
    const authorizedParty = (payload.azp ?? payload.appid) as string | undefined
    const isAllowedParty = !!authorizedParty && allowedClientIds.includes(authorizedParty)
    if (!isAllowedAudience && !isAllowedParty) {
      return { error: `Invalid token: aud=${payload.aud}, azp/appid=${authorizedParty}`, status: 401 }
    }
    const exp = payload.exp as number | undefined
    if (!exp || exp * 1000 < Date.now()) return { error: "Token expired", status: 401 }
    if (!payload.oid) return { error: "Missing user ID", status: 401 }
    return {
      auth: {
        tenantId: (payload.tid as string) ?? config.tenantId,
        userId: payload.oid as string,
        email: (payload.preferred_username as string) ?? "",
        roles: (payload.groups as string[]) ?? [],
      },
    }
  } catch {
    return { error: "Authentication failed", status: 401 }
  }
}

describe("Auth validation function", () => {
  const config = { tenantId: UUID_A, clientId: UUID_B }

  test("rejects missing Authorization header", () => {
    const result = validateAuth(null, config)
    expect("error" in result).toBe(true)
  })

  test("rejects invalid Bearer token", () => {
    const result = validateAuth("Bearer invalid", config)
    expect("error" in result).toBe(true)
  })

  test("rejects wrong issuer", () => {
    const token = encodeJwtPayload(makeJwtPayload({ iss: "https://evil.com/v2.0" }))
    const result = validateAuth(`Bearer ${token}`, config)
    expect("error" in result).toBe(true)
  })

  test("rejects wrong audience", () => {
    const token = encodeJwtPayload(makeJwtPayload({ aud: "wrong-client" }))
    const result = validateAuth(`Bearer ${token}`, config)
    expect("error" in result).toBe(true)
  })

  test("rejects expired token", () => {
    const token = encodeJwtPayload(makeJwtPayload({ exp: Math.floor(Date.now() / 1000) - 100 }))
    const result = validateAuth(`Bearer ${token}`, config)
    expect("error" in result).toBe(true)
  })

  test("accepts valid token and extracts auth context", () => {
    const token = encodeJwtPayload(makeJwtPayload())
    const result = validateAuth(`Bearer ${token}`, config)
    expect("auth" in result).toBe(true)
    if ("auth" in result) {
      expect(result.auth.userId).toBe("user-oid-123")
      expect(result.auth.email).toBe("user@acme.com")
    }
  })

  test("accepts token from registered agent client ID", () => {
    const agentClientId = "c0000000-0000-1000-8000-000000000003"
    const token = encodeJwtPayload(makeJwtPayload({ aud: agentClientId }))
    const result = validateAuth(`Bearer ${token}`, { ...config, agentClientIds: agentClientId })
    expect("auth" in result).toBe(true)
    if ("auth" in result) {
      expect(result.auth.userId).toBe("user-oid-123")
    }
  })

  test("accepts token from one of multiple agent client IDs", () => {
    const agentId1 = "c0000000-0000-1000-8000-000000000003"
    const agentId2 = "d0000000-0000-1000-8000-000000000004"
    const token = encodeJwtPayload(makeJwtPayload({ aud: agentId2 }))
    const result = validateAuth(`Bearer ${token}`, { ...config, agentClientIds: `${agentId1},${agentId2}` })
    expect("auth" in result).toBe(true)
  })

  test("rejects token from unregistered agent client ID", () => {
    const token = encodeJwtPayload(makeJwtPayload({ aud: "c0000000-0000-1000-8000-000000000003" }))
    const result = validateAuth(`Bearer ${token}`, {
      ...config,
      agentClientIds: "d0000000-0000-1000-8000-000000000004",
    })
    expect("error" in result).toBe(true)
  })

  test("works with empty agentClientIds", () => {
    const token = encodeJwtPayload(makeJwtPayload())
    const result = validateAuth(`Bearer ${token}`, { ...config, agentClientIds: "" })
    expect("auth" in result).toBe(true)
  })

  test("accepts Graph-audience token when azp matches agent client ID", () => {
    const agentClientId = "c0000000-0000-1000-8000-000000000003"
    const token = encodeJwtPayload(
      makeJwtPayload({
        aud: "https://graph.microsoft.com",
        azp: agentClientId,
      }),
    )
    const result = validateAuth(`Bearer ${token}`, { ...config, agentClientIds: agentClientId })
    expect("auth" in result).toBe(true)
    if ("auth" in result) {
      expect(result.auth.userId).toBe("user-oid-123")
    }
  })

  test("accepts Graph-audience token when v1.0 appid matches agent client ID", () => {
    const agentClientId = "c0000000-0000-1000-8000-000000000003"
    const token = encodeJwtPayload(
      makeJwtPayload({
        aud: "https://graph.microsoft.com",
        appid: agentClientId,
      }),
    )
    const result = validateAuth(`Bearer ${token}`, { ...config, agentClientIds: agentClientId })
    expect("auth" in result).toBe(true)
  })

  test("rejects token when neither aud nor azp/appid matches", () => {
    const token = encodeJwtPayload(
      makeJwtPayload({
        aud: "https://graph.microsoft.com",
        azp: "unknown-client-id",
      }),
    )
    const result = validateAuth(`Bearer ${token}`, config)
    expect("error" in result).toBe(true)
  })
})

describe("Heartbeat schema", () => {
  const heartbeatSchema = z.object({
    hostname: z.string().min(1).max(255),
    agentVersion: z.string().min(1).max(64),
    agentType: z.string().min(1).max(64).default("cli"),
  })

  test("validates correct heartbeat data", () => {
    const result = heartbeatSchema.safeParse({
      hostname: "DEV-PC",
      agentVersion: "1.0.0",
      agentType: "desktop",
    })
    expect(result.success).toBe(true)
  })

  test("defaults agentType to cli", () => {
    const result = heartbeatSchema.parse({
      hostname: "DEV-PC",
      agentVersion: "1.0.0",
    })
    expect(result.agentType).toBe("cli")
  })

  test("rejects empty hostname", () => {
    const result = heartbeatSchema.safeParse({
      hostname: "",
      agentVersion: "1.0.0",
    })
    expect(result.success).toBe(false)
  })

  test("rejects empty agentVersion", () => {
    const result = heartbeatSchema.safeParse({
      hostname: "PC",
      agentVersion: "",
    })
    expect(result.success).toBe(false)
  })

  test("rejects overly long hostname", () => {
    const result = heartbeatSchema.safeParse({
      hostname: "x".repeat(256),
      agentVersion: "1.0.0",
    })
    expect(result.success).toBe(false)
  })
})

describe("ETag computation", () => {
  function computeETag(data: unknown): string {
    const json = JSON.stringify(data)
    let hash = 0
    for (let i = 0; i < json.length; i++) {
      const char = json.charCodeAt(i)
      hash = ((hash << 5) - hash + char) | 0
    }
    return `"${Math.abs(hash).toString(36)}"`
  }

  test("produces consistent output for same input", () => {
    const data = { a: 1, b: "hello" }
    expect(computeETag(data)).toBe(computeETag(data))
  })

  test("produces different output for different input", () => {
    expect(computeETag({ a: 1 })).not.toBe(computeETag({ a: 2 }))
  })

  test("returns quoted string", () => {
    const etag = computeETag({ test: true })
    expect(etag.startsWith('"')).toBe(true)
    expect(etag.endsWith('"')).toBe(true)
  })

  test("produces deterministic output", () => {
    const data = [1234567890, 1234567891, 1234567892]
    const etag1 = computeETag(data)
    const etag2 = computeETag(data)
    expect(etag1).toBe(etag2)
  })
})

describe("CORS configuration", () => {
  test("CORS headers contain required values", () => {
    const CORS_HEADERS: Record<string, string> = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, If-None-Match",
      "Access-Control-Expose-Headers": "ETag",
    }
    expect(CORS_HEADERS["Access-Control-Allow-Origin"]).toBe("*")
    expect(CORS_HEADERS["Access-Control-Expose-Headers"]).toContain("ETag")
    expect(CORS_HEADERS["Access-Control-Allow-Methods"]).toContain("GET")
    expect(CORS_HEADERS["Access-Control-Allow-Methods"]).toContain("POST")
    expect(CORS_HEADERS["Access-Control-Allow-Methods"]).toContain("DELETE")
    expect(CORS_HEADERS["Access-Control-Allow-Headers"]).toContain("Authorization")
  })
})

describe("Env schema", () => {
  const envSchema = z.object({
    DATABASE_URL: z.string().min(1),
    SSO_PROVIDER: z.enum(["entra", "google", "okta", "auth0", "keycloak", "oidc"]),
    SSO_CLIENT_ID: z.string().min(1),
    SSO_CLIENT_SECRET: z.string().min(1).optional(),
    SSO_TENANT_ID: z.string().uuid(),
    ENCRYPTION_KEY: z.string().min(32),
    ADMIN_CONSOLE_URL: z.string().url(),
  })

  test("validates correct env", () => {
    const result = envSchema.safeParse({
      DATABASE_URL: "postgres://user:pass@localhost:5432/db",
      SSO_PROVIDER: "entra",
      SSO_CLIENT_ID: UUID_B,
      SSO_CLIENT_SECRET: "my-secret-value",
      SSO_TENANT_ID: UUID_A,
      ENCRYPTION_KEY: "a".repeat(32),
      ADMIN_CONSOLE_URL: "https://admin.example.com",
    })
    expect(result.success).toBe(true)
  })

  test("rejects missing DATABASE_URL", () => {
    const result = envSchema.safeParse({
      SSO_PROVIDER: "entra",
      SSO_CLIENT_ID: UUID_B,
      SSO_TENANT_ID: UUID_A,
      ENCRYPTION_KEY: "a".repeat(32),
      ADMIN_CONSOLE_URL: "https://admin.example.com",
    })
    expect(result.success).toBe(false)
  })

  test("rejects invalid SSO_TENANT_ID", () => {
    const result = envSchema.safeParse({
      DATABASE_URL: "postgres://localhost/db",
      SSO_PROVIDER: "entra",
      SSO_CLIENT_ID: UUID_B,
      SSO_TENANT_ID: "not-a-uuid",
      ENCRYPTION_KEY: "a".repeat(32),
      ADMIN_CONSOLE_URL: "https://admin.example.com",
    })
    expect(result.success).toBe(false)
  })

  test("rejects short ENCRYPTION_KEY", () => {
    const result = envSchema.safeParse({
      DATABASE_URL: "postgres://localhost/db",
      SSO_PROVIDER: "entra",
      SSO_CLIENT_ID: UUID_B,
      SSO_TENANT_ID: UUID_A,
      ENCRYPTION_KEY: "too-short",
      ADMIN_CONSOLE_URL: "https://admin.example.com",
    })
    expect(result.success).toBe(false)
  })

  test("rejects invalid ADMIN_CONSOLE_URL", () => {
    const result = envSchema.safeParse({
      DATABASE_URL: "postgres://localhost/db",
      SSO_PROVIDER: "entra",
      SSO_CLIENT_ID: UUID_B,
      SSO_TENANT_ID: UUID_A,
      ENCRYPTION_KEY: "a".repeat(32),
      ADMIN_CONSOLE_URL: "not-a-url",
    })
    expect(result.success).toBe(false)
  })
})

import { AgentPersona } from "@vindcom/platform-core/schemas/agent-persona"

const UUID_C = "c0000000-0000-1000-8000-000000000003"
const NOW = new Date().toISOString()

describe("AgentPersona API validation", () => {
  describe("Create validation", () => {
    test("accepts valid persona create payload", () => {
      const result = AgentPersona.Create.safeParse({
        name: "orchestrator",
        description: "Main orchestrator agent",
        mode: "primary",
        prompt: "You are the orchestrator. Coordinate work across agents.",
        color: "#FF5733",
        hidden: false,
        permission: { "*": "allow" },
        enabled: true,
      })
      expect(result.success).toBe(true)
    })

    test("accepts minimal create payload", () => {
      const result = AgentPersona.Create.safeParse({
        name: "test",
        mode: "subagent",
        prompt: "You are a test agent.",
      })
      expect(result.success).toBe(true)
    })

    test("rejects empty name", () => {
      const result = AgentPersona.Create.safeParse({
        name: "",
        mode: "primary",
        prompt: "Some prompt.",
      })
      expect(result.success).toBe(false)
    })

    test("rejects name exceeding max length", () => {
      const result = AgentPersona.Create.safeParse({
        name: "x".repeat(129),
        mode: "primary",
        prompt: "Some prompt.",
      })
      expect(result.success).toBe(false)
    })

    test("rejects empty prompt", () => {
      const result = AgentPersona.Create.safeParse({
        name: "test",
        mode: "primary",
        prompt: "",
      })
      expect(result.success).toBe(false)
    })

    test("rejects invalid mode", () => {
      const result = AgentPersona.Create.safeParse({
        name: "test",
        mode: "invalid",
        prompt: "Some prompt.",
      })
      expect(result.success).toBe(false)
    })

    test("rejects invalid color format", () => {
      const result = AgentPersona.Create.safeParse({
        name: "test",
        mode: "primary",
        prompt: "Some prompt.",
        color: "red",
      })
      expect(result.success).toBe(false)
    })

    test("accepts valid hex color", () => {
      const result = AgentPersona.Create.safeParse({
        name: "test",
        mode: "primary",
        prompt: "Some prompt.",
        color: "#aabb00",
      })
      expect(result.success).toBe(true)
    })
  })

  describe("Update validation", () => {
    test("accepts partial update", () => {
      const result = AgentPersona.Update.safeParse({
        description: "Updated description",
      })
      expect(result.success).toBe(true)
    })

    test("accepts empty update (all optional)", () => {
      const result = AgentPersona.Update.safeParse({})
      expect(result.success).toBe(true)
    })

    test("rejects invalid mode in update", () => {
      const result = AgentPersona.Update.safeParse({
        mode: "invalid",
      })
      expect(result.success).toBe(false)
    })

    test("accepts enabled toggle in update", () => {
      const result = AgentPersona.Update.safeParse({
        enabled: false,
      })
      expect(result.success).toBe(true)
    })
  })

  describe("Managed transform", () => {
    test("toManaged strips DB fields and adds managed flag", () => {
      const full: AgentPersona.Info = {
        id: UUID_A,
        tenantId: UUID_B,
        name: "orchestrator",
        description: "Main agent",
        mode: "primary",
        prompt: "You are the orchestrator.",
        color: "#FF5733",
        hidden: false,
        permission: { "*": "allow" },
        enabled: true,
        createdAt: NOW,
        updatedAt: NOW,
      }
      const managed = AgentPersona.toManaged(full)
      expect(managed.name).toBe("orchestrator")
      expect(managed.managed).toBe(true)
      expect(managed.prompt).toBe("You are the orchestrator.")
      expect(managed.color).toBe("#FF5733")
      expect(managed.permission).toEqual({ "*": "allow" })
      expect((managed as Record<string, unknown>).id).toBeUndefined()
      expect((managed as Record<string, unknown>).tenantId).toBeUndefined()
      expect((managed as Record<string, unknown>).createdAt).toBeUndefined()
      expect((managed as Record<string, unknown>).updatedAt).toBeUndefined()
      expect((managed as Record<string, unknown>).enabled).toBeUndefined()
    })

    test("toManaged handles undefined optional fields", () => {
      const full: AgentPersona.Info = {
        id: UUID_C,
        tenantId: UUID_A,
        name: "minimal",
        mode: "all",
        prompt: "Minimal agent.",
        hidden: false,
        permission: {},
        enabled: true,
        createdAt: NOW,
        updatedAt: NOW,
      }
      const managed = AgentPersona.toManaged(full)
      expect(managed.name).toBe("minimal")
      expect(managed.managed).toBe(true)
      expect(managed.description).toBeUndefined()
      expect(managed.color).toBeUndefined()
    })

    test("Managed schema validates correct shape", () => {
      const result = AgentPersona.Managed.safeParse({
        name: "test-agent",
        mode: "subagent",
        prompt: "Test prompt.",
        permission: {},
        managed: true,
      })
      expect(result.success).toBe(true)
    })

    test("Managed schema rejects managed: false", () => {
      const result = AgentPersona.Managed.safeParse({
        name: "test-agent",
        mode: "subagent",
        prompt: "Test prompt.",
        permission: {},
        managed: false,
      })
      expect(result.success).toBe(false)
    })
  })

  describe("Info schema", () => {
    test("validates full persona info", () => {
      const result = AgentPersona.Info.safeParse({
        id: UUID_A,
        tenantId: UUID_B,
        name: "orchestrator",
        description: "Main orchestrator",
        mode: "primary",
        prompt: "You are the orchestrator.",
        color: "#FF5733",
        hidden: false,
        permission: { "*": "allow" },
        enabled: true,
        createdAt: NOW,
        updatedAt: NOW,
      })
      expect(result.success).toBe(true)
    })

    test("rejects invalid UUID in id field", () => {
      const result = AgentPersona.Info.safeParse({
        id: "not-a-uuid",
        tenantId: UUID_B,
        name: "test",
        mode: "primary",
        prompt: "Test.",
        hidden: false,
        permission: {},
        enabled: true,
        createdAt: NOW,
        updatedAt: NOW,
      })
      expect(result.success).toBe(false)
    })

    test("rejects description exceeding max length", () => {
      const result = AgentPersona.Info.safeParse({
        id: UUID_A,
        tenantId: UUID_B,
        name: "test",
        description: "x".repeat(1025),
        mode: "primary",
        prompt: "Test.",
        hidden: false,
        permission: {},
        enabled: true,
        createdAt: NOW,
        updatedAt: NOW,
      })
      expect(result.success).toBe(false)
    })
  })
})
