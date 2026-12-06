import { beforeEach, describe, expect, it, mock } from "bun:test"
import * as actualEnv from "#runtime-env"
import { StandardWebhookSecretSchema } from "@vindcom/platform-core/security/standard-webhooks"
import { FOREIGN_TENANT_ID, HOME_TENANT_ID } from "./route-access.test-fixture"

const KEY = "e".repeat(64)
type Row = Record<string, unknown>
let rows: Row[] = []
const writes: Array<{ values: Row; set: Row | undefined }> = []

mock.module("#runtime-env", () => ({ ...actualEnv, env: () => ({ ENCRYPTION_KEY: KEY }) }))
mock.module("#db", () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => rows.slice(0, 1),
        }),
      }),
    }),
    insert: () => ({
      values: (values: Row) => ({
        onConflictDoUpdate: async (options: { set: Row }) => {
          writes.push({ values, set: options.set })
          rows = [{ ...(rows[0] ?? {}), ...values }]
        },
      }),
    }),
  }),
}))

const { openSiemSigningSecret, rotateSiemSigningSecret, siemExportDestination, siemSigningSecretStatus } = await import(
  "./siem-signing-secret"
)

describe("SIEM signing secret store", () => {
  beforeEach(() => {
    rows = []
    writes.length = 0
  })

  it("reports no secret before the first rotation", async () => {
    expect(await siemSigningSecretStatus(HOME_TENANT_ID)).toEqual({ configured: false, rotatedAt: null })
    await expect(openSiemSigningSecret(HOME_TENANT_ID)).rejects.toMatchObject({
      status: 409,
      code: "siem_signing_secret_missing",
    })
  })

  it("stores only the sealed secret and returns the plaintext once", async () => {
    const rotated = await rotateSiemSigningSecret(HOME_TENANT_ID)
    expect(StandardWebhookSecretSchema.safeParse(rotated.signingSecret).success).toBe(true)
    const written = writes[0]!
    expect(written.values.tenantId).toBe(HOME_TENANT_ID)
    expect(String(written.values.siemExportSigningSecretEnc)).not.toContain(rotated.signingSecret.slice(6))
    expect(written.set).toEqual({
      siemExportSigningSecretEnc: written.values.siemExportSigningSecretEnc,
      siemExportSigningSecretRotatedAt: written.values.siemExportSigningSecretRotatedAt,
    })
    expect(await openSiemSigningSecret(HOME_TENANT_ID)).toBe(rotated.signingSecret)
    expect(await siemSigningSecretStatus(HOME_TENANT_ID)).toEqual({ configured: true, rotatedAt: rotated.rotatedAt })
  })

  it("binds the sealed secret to its tenant", async () => {
    await rotateSiemSigningSecret(HOME_TENANT_ID)
    await expect(openSiemSigningSecret(FOREIGN_TENANT_ID)).rejects.toThrow()
  })

  it("replaces the secret on every rotation", async () => {
    const first = await rotateSiemSigningSecret(HOME_TENANT_ID)
    const second = await rotateSiemSigningSecret(HOME_TENANT_ID)
    expect(second.signingSecret).not.toBe(first.signingSecret)
    expect(await openSiemSigningSecret(HOME_TENANT_ID)).toBe(second.signingSecret)
  })

  it("resolves the configured destination only when both the URL and the secret exist", async () => {
    rows = [{ siemExportWebhookUrl: null, siemExportSigningSecretEnc: null }]
    await expect(siemExportDestination(HOME_TENANT_ID)).rejects.toMatchObject({
      status: 409,
      code: "siem_destination_missing",
    })
    rows = [{ siemExportWebhookUrl: "https://siem.example/ingest", siemExportSigningSecretEnc: null }]
    await expect(siemExportDestination(HOME_TENANT_ID)).rejects.toMatchObject({ code: "siem_signing_secret_missing" })
    const rotated = await rotateSiemSigningSecret(HOME_TENANT_ID)
    expect(await siemExportDestination(HOME_TENANT_ID)).toEqual({
      webhookUrl: "https://siem.example/ingest",
      signingSecret: rotated.signingSecret,
    })
  })
})
