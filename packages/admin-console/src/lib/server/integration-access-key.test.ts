import { describe, it, expect, mock, afterAll } from "bun:test"

import * as __actualEnv from "#runtime-env"
import { useUnlimitedEdition } from "#lib/server/edition-limit.test-support.ts"

useUnlimitedEdition()
mock.module("#runtime-env", () => ({
  ...__actualEnv,
  env: () => ({}),
}))

let transaction: Record<string, unknown> = {}
let decryptedReceiptToken = "igk_replayed"

let dbRows: unknown[] = []

mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => dbRows,
        }),
      }),
    }),
  }),
  withTenantDbTransaction: async (_tenantId: string, fn: (tx: Record<string, unknown>) => Promise<unknown>) =>
    fn(transaction),
}))

mock.module("#lib/server/secret-fields.ts", () => ({
  encryptTenantField: async () => "encrypted-receipt",
  readTenantField: async () => ({ token: decryptedReceiptToken }),
}))

const {
  generateIntegrationPlaintextToken,
  hashIntegrationToken,
  integrationKeyIsUsable,
  integrationTokenPrefix,
  isValidIpAllowlistEntry,
  assertValidIpAllowlist,
  integrationKeyAllowedModelIdsAreValid,
  integrationKeyTokenIsUsable,
  integrationKeyMayReplayRotationReceipt,
  rotateIntegrationKeyToken,
  rotateIntegrationKeyTokenByCurrentHash,
  rotationReceiptIsPurgeable,
  purgeExpiredRotationReceipt,
  resolveConfiguredIntegrationTenantId,
  assertActivatableMcpServerNames,
  syntheticIntegrationEmail,
  createSyntheticIntegrationUser,
  listSelectableModels,
} = await import("./integration-access-key")

describe("integration-access-key helpers", () => {
  it("generateIntegrationPlaintextToken uses igk_ prefix and hex body", async () => {
    const token = await generateIntegrationPlaintextToken()
    expect(token.startsWith(integrationTokenPrefix())).toBe(true)
    expect(token.length).toBe(integrationTokenPrefix().length + 128)
  })

  it("hashIntegrationToken returns 64-char hex sha256", async () => {
    const hash = await hashIntegrationToken("igk_sample")
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
    const again = await hashIntegrationToken("igk_sample")
    expect(again).toBe(hash)
  })

  it("integrationKeyIsUsable rejects revoked keys", () => {
    const row = {
      id: "key-1",
      tenantId: "tenant-1",
      actingUserId: "user-1",
      tokenHash: "hash",
      label: "n8n",
      roleIds: ["role-1"],
      allowedModelIds: [],
      expiresAt: null,
      revoked: true,
      ipAllowlist: [],
      rateLimitRpm: null,
      createdBy: "admin-1",
      createdByEmail: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    }
    expect(integrationKeyIsUsable(row)).toBe(false)
  })

  it("integrationKeyIsUsable rejects expired keys", () => {
    const row = {
      id: "key-1",
      tenantId: "tenant-1",
      actingUserId: "user-1",
      tokenHash: "hash",
      label: "n8n",
      roleIds: ["role-1"],
      allowedModelIds: [],
      expiresAt: new Date(Date.now() - 60_000),
      revoked: false,
      ipAllowlist: [],
      rateLimitRpm: null,
      createdBy: "admin-1",
      createdByEmail: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    }
    expect(integrationKeyIsUsable(row)).toBe(false)
  })

  it("integrationKeyIsUsable rejects expiry at the current instant and corrupt expiry values", () => {
    const row = {
      id: "key-1",
      tenantId: "tenant-1",
      actingUserId: "user-1",
      tokenHash: "hash",
      label: "n8n",
      roleIds: ["role-1"],
      allowedModelIds: [],
      expiresAt: new Date(Date.now()),
      revoked: false,
      ipAllowlist: [],
      rateLimitRpm: null,
      createdBy: "admin-1",
      createdByEmail: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    }
    expect(integrationKeyIsUsable(row)).toBe(false)
    expect(integrationKeyIsUsable({ ...row, expiresAt: new Date("invalid") })).toBe(false)
  })

  it("accepts a previous token only during its bounded overlap window", () => {
    const row = {
      id: "key-1",
      tenantId: "tenant-1",
      actingUserId: "user-1",
      tokenHash: "new",
      previousTokenHash: "old",
      previousTokenExpiresAt: new Date(Date.now() + 60_000),
      label: "n8n",
      roleIds: ["role-1"],
      allowedModelIds: [],
      expiresAt: null,
      revoked: false,
      ipAllowlist: [],
      rateLimitRpm: null,
      createdBy: "admin-1",
      createdByEmail: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    }
    expect(integrationKeyTokenIsUsable(row, "new")).toBe(true)
    expect(integrationKeyTokenIsUsable(row, "old")).toBe(true)
    expect(integrationKeyTokenIsUsable({ ...row, previousTokenExpiresAt: new Date(Date.now() - 1) }, "old")).toBe(false)
    expect(integrationKeyTokenIsUsable({ ...row, revoked: true }, "old")).toBe(false)
  })

  it("replays a receipt only for its Idempotency-Key and a live current or predecessor credential", () => {
    const row = {
      id: "key-1",
      tenantId: "tenant-1",
      actingUserId: "user-1",
      tokenHash: "new",
      previousTokenHash: "old",
      previousTokenExpiresAt: new Date(Date.now() + 60_000),
      rotationReceiptIdempotencyKey: "request-key-0001",
      rotationReceiptOverlapSeconds: 60,
      rotationReceiptTokenEnc: "encrypted",
      rotationReceiptExpiresAt: new Date(Date.now() + 60_000),
      label: "n8n",
      roleIds: ["role-1"],
      allowedModelIds: [],
      expiresAt: null,
      revoked: false,
      ipAllowlist: [],
      rateLimitRpm: null,
      createdBy: "admin-1",
      createdByEmail: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    }
    expect(integrationKeyMayReplayRotationReceipt(row as never, "new", "request-key-0001")).toBe(true)
    expect(integrationKeyMayReplayRotationReceipt(row as never, "old", "request-key-0001")).toBe(true)
    expect(integrationKeyMayReplayRotationReceipt(row as never, "old", "different")).toBe(false)
    expect(
      integrationKeyMayReplayRotationReceipt(
        { ...row, previousTokenExpiresAt: new Date(Date.now() - 1) } as never,
        "old",
        "request-key-0001",
      ),
    ).toBe(false)
    expect(integrationKeyMayReplayRotationReceipt({ ...row, revoked: true } as never, "old", "request-key-0001")).toBe(
      false,
    )
  })

  it("rejects zero-overlap self rotation before opening a transaction", async () => {
    transaction = {
      select: () => {
        throw new Error("transaction must not start")
      },
    }
    await expect(
      rotateIntegrationKeyTokenByCurrentHash({
        tokenHash: "a".repeat(64),
        tenantId: "tenant-1",
        overlapSeconds: 0,
        idempotencyKey: "11111111-1111-4111-8111-111111111111",
      }),
    ).rejects.toMatchObject({ code: "invalid_request", details: { issues: [{ path: "overlapSeconds" }] } })
  })

  it("clears an old self-rotation receipt in the actual administrator rotation update", async () => {
    let updateValues: Record<string, unknown> | undefined
    const row = {
      id: "key-1",
      tenantId: "tenant-1",
      tokenHash: "old-hash",
      previousTokenHash: null,
      previousTokenExpiresAt: null,
      revoked: false,
    }
    transaction = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => ({
              for: async () => [row],
            }),
          }),
        }),
      }),
      update: () => ({
        set: (values: Record<string, unknown>) => {
          updateValues = values
          return {
            where: () => ({
              returning: async () => [row],
            }),
          }
        },
      }),
    }

    await rotateIntegrationKeyToken({ keyId: "key-1", tenantId: "tenant-1", overlapSeconds: 60 })
    expect(updateValues).toMatchObject({
      rotationReceiptIdempotencyKey: null,
      rotationReceiptOverlapSeconds: null,
      rotationReceiptTokenEnc: null,
      rotationReceiptExpiresAt: null,
    })
  })

  it("keeps the replay receipt live for the full predecessor overlap in the actual self-rotation update", async () => {
    let updateValues: Record<string, unknown> | undefined
    const row = {
      id: "key-1",
      tenantId: "tenant-1",
      tokenHash: "a".repeat(64),
      previousTokenHash: null,
      previousTokenExpiresAt: null,
      rotationReceiptIdempotencyKey: null,
      rotationReceiptOverlapSeconds: null,
      rotationReceiptTokenEnc: null,
      rotationReceiptExpiresAt: null,
      selfRotationEnabled: true,
      revoked: false,
      expiresAt: null,
    }
    transaction = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => ({
              for: async () => [row],
            }),
          }),
        }),
      }),
      update: () => ({
        set: (values: Record<string, unknown>) => {
          updateValues = values
          return {
            where: () => ({
              returning: async () => [row],
            }),
          }
        },
      }),
    }

    await rotateIntegrationKeyTokenByCurrentHash({
      tokenHash: "a".repeat(64),
      tenantId: "tenant-1",
      overlapSeconds: 1_800,
      idempotencyKey: "11111111-1111-4111-8111-111111111111",
    })
    expect(updateValues?.previousTokenExpiresAt).toBeInstanceOf(Date)
    expect(updateValues?.rotationReceiptExpiresAt).toBe(updateValues?.previousTokenExpiresAt)
    expect((updateValues?.rotationReceiptExpiresAt as Date).getTime()).toBeGreaterThan(Date.now() + 1_790_000)
  })

  it("replays a valid receipt through the self-rotation transaction for a live predecessor", async () => {
    const row = {
      id: "key-1",
      tenantId: "tenant-1",
      tokenHash: await hashIntegrationToken("igk_replayed"),
      previousTokenHash: "old-hash",
      previousTokenExpiresAt: new Date(Date.now() + 60_000),
      rotationReceiptIdempotencyKey: "11111111-1111-4111-8111-111111111111",
      rotationReceiptOverlapSeconds: 60,
      rotationReceiptTokenEnc: "encrypted-receipt",
      rotationReceiptExpiresAt: new Date(Date.now() + 60_000),
      selfRotationEnabled: true,
      revoked: false,
      expiresAt: null,
    }
    transaction = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => ({
              for: async () => [row],
            }),
          }),
        }),
      }),
      update: () => {
        throw new Error("receipt replay must not rotate again")
      },
    }

    decryptedReceiptToken = "igk_replayed"
    await expect(
      rotateIntegrationKeyTokenByCurrentHash({
        tokenHash: "old-hash",
        tenantId: "tenant-1",
        overlapSeconds: 60,
        idempotencyKey: row.rotationReceiptIdempotencyKey,
      }),
    ).resolves.toMatchObject({ plaintextToken: "igk_replayed", replayed: true })

    decryptedReceiptToken = "igk_other_key"
    await expect(
      rotateIntegrationKeyTokenByCurrentHash({
        tokenHash: "old-hash",
        tenantId: "tenant-1",
        overlapSeconds: 60,
        idempotencyKey: row.rotationReceiptIdempotencyKey,
      }),
    ).rejects.toThrow("rotation receipt is invalid")

    decryptedReceiptToken = "corrupt"
    await expect(
      rotateIntegrationKeyTokenByCurrentHash({
        tokenHash: "old-hash",
        tenantId: "tenant-1",
        overlapSeconds: 60,
        idempotencyKey: row.rotationReceiptIdempotencyKey,
      }),
    ).rejects.toThrow("rotation receipt is invalid")
    decryptedReceiptToken = "igk_replayed"

    await expect(
      rotateIntegrationKeyTokenByCurrentHash({
        tokenHash: "old-hash",
        tenantId: "tenant-1",
        overlapSeconds: 120,
        idempotencyKey: row.rotationReceiptIdempotencyKey,
      }),
    ).rejects.toMatchObject({ status: 409, code: "idempotency_key_reused" })
  })

  it("isValidIpAllowlistEntry accepts IPv4 and IPv6 addresses and CIDRs", () => {
    expect(isValidIpAllowlistEntry("10.0.0.0/8")).toBe(true)
    expect(isValidIpAllowlistEntry("198.51.100.22")).toBe(true)
    expect(isValidIpAllowlistEntry("2001:db8::1")).toBe(true)
    expect(isValidIpAllowlistEntry("2001:db8::/32")).toBe(true)
    expect(isValidIpAllowlistEntry("not-an-ip")).toBe(false)
    expect(isValidIpAllowlistEntry("999.0.0.0")).toBe(false)
    expect(isValidIpAllowlistEntry("2001:db8::/129")).toBe(false)
    expect(isValidIpAllowlistEntry("fe80::1%eth0")).toBe(false)
    expect(isValidIpAllowlistEntry("10.0.0.0/8/1")).toBe(false)
  })

  it("assertValidIpAllowlist allows empty list", () => {
    expect(() => assertValidIpAllowlist([])).not.toThrow()
  })

  it("assertValidIpAllowlist rejects invalid entry", () => {
    expect(() => assertValidIpAllowlist(["bad-entry"])).toThrow()
  })

  it("rejects model restriction values that could split a gateway header", () => {
    const row = {
      allowedModelIds: ["openai:gpt-4o,admin:all"],
    }
    expect(integrationKeyAllowedModelIdsAreValid(row as never)).toBe(false)
  })
})

afterAll(() => {
  mock.restore()
})

describe("rotation receipt retention", () => {
  const receiptRow = (overrides: Record<string, unknown>) => ({
    id: "key-1",
    tenantId: "tenant-1",
    rotationReceiptTokenEnc: "encrypted-receipt",
    rotationReceiptExpiresAt: new Date(Date.now() - 60_000),
    ...overrides,
  })

  it("has nothing to purge when no receipt was ever written", () => {
    expect(
      rotationReceiptIsPurgeable(receiptRow({ rotationReceiptTokenEnc: null, rotationReceiptExpiresAt: null })),
    ).toBe(false)
  })

  it("keeps a receipt that is still inside its replay window", () => {
    expect(rotationReceiptIsPurgeable(receiptRow({ rotationReceiptExpiresAt: new Date(Date.now() + 60_000) }))).toBe(
      false,
    )
  })

  it("purges a receipt whose replay window has closed", () => {
    expect(rotationReceiptIsPurgeable(receiptRow({}))).toBe(true)
  })

  it("purges a receipt that carries no expiry, because it can never be replayed", () => {
    expect(rotationReceiptIsPurgeable(receiptRow({ rotationReceiptExpiresAt: null }))).toBe(true)
  })

  it("clears all three receipt columns so the stored token stops existing", async () => {
    let updateValues: Record<string, unknown> | undefined
    transaction = {
      update: () => ({
        set: (values: Record<string, unknown>) => {
          updateValues = values
          return { where: async () => undefined }
        },
      }),
    }
    await purgeExpiredRotationReceipt(receiptRow({}))
    expect(updateValues).toMatchObject({
      rotationReceiptIdempotencyKey: null,
      rotationReceiptOverlapSeconds: null,
      rotationReceiptTokenEnc: null,
      rotationReceiptExpiresAt: null,
    })
  })

  it("does not touch the database when there is nothing to purge", async () => {
    transaction = {
      update: () => {
        throw new Error("transaction must not start")
      },
    }
    await purgeExpiredRotationReceipt(receiptRow({ rotationReceiptExpiresAt: new Date(Date.now() + 60_000) }))
    await purgeExpiredRotationReceipt(receiptRow({ rotationReceiptTokenEnc: null, rotationReceiptExpiresAt: null }))
  })
})

describe("configured deployment tenant", () => {
  it("resolves the pinned deployment tenant rather than counting enabled rows", async () => {
    dbRows = [{ id: "tenant-pinned" }]
    expect(await resolveConfiguredIntegrationTenantId()).toBe("tenant-pinned")
  })

  it("refuses to guess when no deployment tenant is pinned", async () => {
    dbRows = []
    await expect(resolveConfiguredIntegrationTenantId()).rejects.toThrow(/deployment tenant/i)
  })
})

describe("mcp activation on an integration key", () => {
  const withServers = (rows: Array<{ name: string; credentialMode: string }>) => {
    transaction = {
      select: () => ({
        from: () => ({
          where: async () => rows,
        }),
      }),
    }
  }

  it("accepts servers a machine client can reach unattended", async () => {
    withServers([
      { name: "context7", credentialMode: "none" },
      { name: "jira", credentialMode: "tenant_shared" },
    ])
    await assertActivatableMcpServerNames("tenant-1", ["context7", "jira"])
  })

  it("refuses a server that needs each person to authorise in a browser", async () => {
    withServers([{ name: "github", credentialMode: "per_user_oauth" }])
    await expect(assertActivatableMcpServerNames("tenant-1", ["github"])).rejects.toMatchObject({
      status: 400,
      code: "invalid_request",
      details: { issues: [{ path: "mcpServerNames.0" }] },
    })
  })

  it("refuses a name that is not a server in this deployment", async () => {
    withServers([{ name: "context7", credentialMode: "none" }])
    await expect(assertActivatableMcpServerNames("tenant-1", ["context7", "ghost"])).rejects.toMatchObject({
      status: 400,
      code: "invalid_request",
      details: { issues: [{ path: "mcpServerNames.1", message: "No MCP server has this name" }] },
    })
  })

  it("does not query at all when no servers are named", async () => {
    transaction = {
      select: () => {
        throw new Error("transaction must not start")
      },
    }
    await assertActivatableMcpServerNames("tenant-1", [])
    await assertActivatableMcpServerNames("tenant-1", ["   "])
  })
})

describe("service-account integration keys", () => {
  it("gives two keys with the same label distinct service-account addresses", () => {
    const first = syntheticIntegrationEmail({
      tenantSlug: "acme",
      keyId: "11111111-2222-3333-4444-555555555555",
      label: "n8n",
    })
    const second = syntheticIntegrationEmail({
      tenantSlug: "acme",
      keyId: "66666666-7777-8888-9999-aaaaaaaaaaaa",
      label: "n8n",
    })
    expect(first).not.toBe(second)
    expect(first.endsWith("@acme.integration.internal")).toBe(true)
    expect(second.endsWith("@acme.integration.internal")).toBe(true)
  })

  it("keeps the label readable in the address and falls back when it has no usable characters", () => {
    expect(
      syntheticIntegrationEmail({
        tenantSlug: "acme",
        keyId: "abcdef01-0000-0000-0000-000000000000",
        label: "My  n8n!",
      }),
    ).toBe("my-n8n-abcdef01@acme.integration.internal")
    expect(
      syntheticIntegrationEmail({ tenantSlug: "acme", keyId: "abcdef01-0000-0000-0000-000000000000", label: "!!!" }),
    ).toBe("integration-abcdef01@acme.integration.internal")
  })

  it("marks the principal as a non-human identity the validate path can recognise", async () => {
    const inserted: Array<Record<string, unknown>> = []
    const tx = {
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => [{ slug: "acme" }] }),
        }),
      }),
      insert: () => ({
        values: (value: Record<string, unknown>) => {
          inserted.push(value)
          return { returning: async () => [{ id: "user-1" }] }
        },
      }),
    }

    const userId = await createSyntheticIntegrationUser(tx as never, {
      tenantId: "t1",
      keyId: "abcdef01-0000-0000-0000-000000000000",
      label: "n8n",
    })

    expect(userId).toBe("user-1")
    expect(inserted).toHaveLength(1)
    expect(inserted[0]!.idpUserId).toBe("integration:abcdef01-0000-0000-0000-000000000000")
    expect(inserted[0]!.authSource).toBe("integration")
    expect(inserted[0]!.displayName).toBe("Integration: n8n")
    expect(inserted[0]!.enabled).toBe(true)
  })
})

describe("listSelectableModels", () => {
  it("returns provider-qualified refs sorted, carrying the role restriction for the caller to apply", async () => {
    transaction = {
      select: () => ({
        from: () => ({
          where: async () => [
            { providerId: "openai", modelId: "gpt-4o", allowedRoleIds: ["role-a"] },
            { providerId: "azure", modelId: "my-deployment", allowedRoleIds: [] },
          ],
        }),
      }),
    }

    const models = await listSelectableModels("t1")

    expect(models.map((model) => model.ref)).toEqual(["azure:my-deployment", "openai:gpt-4o"])
    expect(models[0]!.allowedRoleIds).toEqual([])
    expect(models[1]!.allowedRoleIds).toEqual(["role-a"])
  })

  it("treats a null role restriction as unrestricted rather than throwing", async () => {
    transaction = {
      select: () => ({
        from: () => ({
          where: async () => [{ providerId: "openai", modelId: "gpt-4o", allowedRoleIds: null }],
        }),
      }),
    }

    const models = await listSelectableModels("t1")

    expect(models).toHaveLength(1)
    expect(models[0]!.allowedRoleIds).toEqual([])
  })
})
