import { describe, expect, test } from "bun:test"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { DeploymentRecovery } from "@vindcom/platform-core/security/deployment-recovery"
import vectors from "./config-signature-fixtures/recovery-vectors.json"

const DEPLOYMENT_ID = vectors.deploymentId
const FOREIGN_DEPLOYMENT_ID = vectors.foreignDeploymentId

function sheetText(sheet: DeploymentRecovery.Sheet): string {
  return JSON.stringify(sheet)
}

describe("recovery key sheet", () => {
  test("a generated sheet parses back to the same public key and a usable private key", async () => {
    const sheet = await DeploymentRecovery.generateSheet(DEPLOYMENT_ID, new Date("2026-10-17T00:00:00.000Z"))
    expect(sheet.type).toBe(DeploymentRecovery.SHEET_TYPE)
    expect(sheet.deploymentId).toBe(DEPLOYMENT_ID)
    expect(await ConfigSignature.deriveKid(sheet.publicKey)).toBe(sheet.kid)
    expect(sheet.checksum).toMatch(/^[0-9a-f]{4}(-[0-9a-f]{4}){3}$/)
    const parsed = await DeploymentRecovery.parseSheet(sheetText(sheet))
    expect(parsed.ok).toBe(true)
    if (parsed.ok)
      expect(DeploymentRecovery.publicKeyOf(parsed.sheet)).toEqual({ kid: sheet.kid, publicKey: sheet.publicKey })
  })

  test("two generated sheets never share a key", async () => {
    const a = await DeploymentRecovery.generateSheet(DEPLOYMENT_ID)
    const b = await DeploymentRecovery.generateSheet(DEPLOYMENT_ID)
    expect(a.kid).not.toBe(b.kid)
    expect(a.privateKey).not.toBe(b.privateKey)
  })

  test("the frozen sheet has the frozen checksum", async () => {
    expect(await DeploymentRecovery.checksum(vectors.recoverySheet)).toBe(vectors.recoverySheet.checksum)
    const parsed = await DeploymentRecovery.parseSheet(JSON.stringify(vectors.recoverySheet))
    expect(parsed.ok).toBe(true)
  })

  test("a transcription error in any field fails the checksum", async () => {
    const original = vectors.recoverySheet
    const flipped = original.deploymentId.replace(/1/, "2")
    expect(await DeploymentRecovery.parseSheet(JSON.stringify({ ...original, deploymentId: flipped }))).toEqual({
      ok: false,
      reason: "checksum",
    })
    expect(
      await DeploymentRecovery.parseSheet(JSON.stringify({ ...original, checksum: "0000-0000-0000-0000" })),
    ).toEqual({ ok: false, reason: "checksum" })
  })

  test("a sheet whose private key does not match its public key is rejected even with a fresh checksum", async () => {
    const other = await DeploymentRecovery.generateSheet(DEPLOYMENT_ID)
    const mixed = { ...vectors.recoverySheet, privateKey: other.privateKey }
    const withChecksum = { ...mixed, checksum: await DeploymentRecovery.checksum(mixed) }
    expect(await DeploymentRecovery.parseSheet(JSON.stringify(withChecksum))).toEqual({
      ok: false,
      reason: "key-mismatch",
    })
  })

  test("malformed, oversized, duplicate-key and extra-field sheets are rejected", async () => {
    const text = JSON.stringify(vectors.recoverySheet)
    expect(await DeploymentRecovery.parseSheet("not json")).toEqual({ ok: false, reason: "malformed" })
    expect(await DeploymentRecovery.parseSheet(" ".repeat(70_000) + text)).toEqual({ ok: false, reason: "malformed" })
    expect(await DeploymentRecovery.parseSheet(text.replace("{", '{"kid":"k1_AAAAAAAAAAAAAAAA",'))).toEqual({
      ok: false,
      reason: "malformed",
    })
    expect(await DeploymentRecovery.parseSheet(JSON.stringify({ ...vectors.recoverySheet, extra: true }))).toEqual({
      ok: false,
      reason: "malformed",
    })
  })

  test("the printable form carries the deployment id, key id and checksum", async () => {
    const printable = DeploymentRecovery.printable(DeploymentRecovery.Sheet.parse(vectors.recoverySheet))
    expect(printable).toContain(vectors.recoverySheet.deploymentId)
    expect(printable).toContain(vectors.recoverySheet.kid)
    expect(printable).toContain(vectors.recoverySheet.checksum)
    expect(printable).toContain(vectors.recoverySheet.privateKey)
  })
})

describe("recovery endorsement of a rebuilt console signing key", () => {
  test("the frozen sheet reproduces the frozen endorsement byte for byte", async () => {
    const parsed = await DeploymentRecovery.parseSheet(JSON.stringify(vectors.recoverySheet))
    if (!parsed.ok) throw new Error("fixture sheet must parse")
    const link = await DeploymentRecovery.endorseSigningKey({
      sheet: parsed.sheet,
      deploymentId: DEPLOYMENT_ID,
      subject: vectors.keys.restoredSigning,
    })
    expect(link).toEqual(vectors.links.recoveryEndorsement)
  })

  test("endorsing for another deployment than the sheet names is refused", async () => {
    const parsed = await DeploymentRecovery.parseSheet(JSON.stringify(vectors.recoverySheet))
    if (!parsed.ok) throw new Error("fixture sheet must parse")
    await expect(
      DeploymentRecovery.endorseSigningKey({
        sheet: parsed.sheet,
        deploymentId: FOREIGN_DEPLOYMENT_ID,
        subject: vectors.keys.restoredSigning,
      }),
    ).rejects.toThrow(DeploymentRecovery.RecoveryError)
  })

  test("endorsing a key whose id does not match its bytes is refused", async () => {
    const parsed = await DeploymentRecovery.parseSheet(JSON.stringify(vectors.recoverySheet))
    if (!parsed.ok) throw new Error("fixture sheet must parse")
    await expect(
      DeploymentRecovery.endorseSigningKey({
        sheet: parsed.sheet,
        deploymentId: DEPLOYMENT_ID,
        subject: { kid: vectors.keys.oldSigning.kid, publicKey: vectors.keys.restoredSigning.publicKey },
      }),
    ).rejects.toThrow(DeploymentRecovery.RecoveryError)
  })

  test("endorsing the recovery key itself is refused", async () => {
    const parsed = await DeploymentRecovery.parseSheet(JSON.stringify(vectors.recoverySheet))
    if (!parsed.ok) throw new Error("fixture sheet must parse")
    await expect(
      DeploymentRecovery.endorseSigningKey({
        sheet: parsed.sheet,
        deploymentId: DEPLOYMENT_ID,
        subject: vectors.keys.recovery,
      }),
    ).rejects.toThrow(DeploymentRecovery.RecoveryError)
  })
})

describe("recovery key rotation", () => {
  test("rotation produces a new sheet and a rotation link the old key signed", async () => {
    const parsed = await DeploymentRecovery.parseSheet(JSON.stringify(vectors.recoverySheet))
    if (!parsed.ok) throw new Error("fixture sheet must parse")
    const rotated = await DeploymentRecovery.rotate(parsed.sheet)
    expect(rotated.sheet.deploymentId).toBe(DEPLOYMENT_ID)
    expect(rotated.sheet.kid).not.toBe(vectors.keys.recovery.kid)
    expect(rotated.link.endorsedBy).toBe(vectors.keys.recovery.kid)
    expect(rotated.link.kid).toBe(rotated.sheet.kid)
    expect(
      await DeploymentRecovery.verifyRotation({
        deploymentId: DEPLOYMENT_ID,
        current: vectors.keys.recovery,
        link: rotated.link,
      }),
    ).toBe(true)
    expect(
      await DeploymentRecovery.verifyRotation({
        deploymentId: DEPLOYMENT_ID,
        current: vectors.keys.foreignRecovery,
        link: rotated.link,
      }),
    ).toBe(false)
    expect(
      await DeploymentRecovery.verifyRotation({
        deploymentId: FOREIGN_DEPLOYMENT_ID,
        current: vectors.keys.recovery,
        link: rotated.link,
      }),
    ).toBe(false)
  })

  test("an endorsement link can never pass as a rotation proof", async () => {
    expect(
      await DeploymentRecovery.verifyRotation({
        deploymentId: DEPLOYMENT_ID,
        current: vectors.keys.recovery,
        link: vectors.links.recoveryEndorsement,
      }),
    ).toBe(false)
  })
})

describe("restore documents", () => {
  const request: DeploymentRecovery.RestoreRequest = {
    type: DeploymentRecovery.RESTORE_REQUEST_TYPE,
    v: 1,
    deploymentId: DEPLOYMENT_ID,
    recovery: vectors.keys.recovery,
    signingKey: vectors.keys.restoredSigning,
  }

  test("a restore request round-trips", () => {
    expect(DeploymentRecovery.parseRestoreRequest(JSON.stringify(request))).toEqual({ success: true, data: request })
  })

  test("a restore file with and without an endorsement parses", () => {
    const prepare = {
      type: DeploymentRecovery.RESTORE_FILE_TYPE,
      v: 1,
      deploymentId: DEPLOYMENT_ID,
      recovery: vectors.keys.recovery,
    }
    expect(DeploymentRecovery.parseRestoreFile(JSON.stringify(prepare)).success).toBe(true)
    const complete = { ...prepare, endorsement: vectors.links.recoveryEndorsement }
    expect(DeploymentRecovery.parseRestoreFile(JSON.stringify(complete)).success).toBe(true)
    const sso = {
      ...complete,
      directory: { idpType: "entra", directoryId: "33333333-3333-4333-8333-333333333333", adminGroups: ["g-admins"] },
    }
    expect(DeploymentRecovery.parseRestoreFile(JSON.stringify(sso)).success).toBe(true)
  })

  test("restore files reject unknown fields, bad ids, null optionals and SSO directories without an administrator", () => {
    const base = {
      type: DeploymentRecovery.RESTORE_FILE_TYPE,
      v: 1,
      deploymentId: DEPLOYMENT_ID,
      recovery: vectors.keys.recovery,
    }
    const rejected = [
      { ...base, token: "x" },
      { ...base, deploymentId: "AAAAAAAA-1111-4111-8111-111111111111" },
      { ...base, deploymentId: "../../etc/passwd" },
      { ...base, endorsement: null },
      { ...base, v: 2 },
      { ...base, directory: { idpType: "entra", directoryId: "d", adminGroups: [] } },
      { ...base, directory: { idpType: "local", directoryId: "local" } },
    ]
    for (const document of rejected) {
      expect(DeploymentRecovery.parseRestoreFile(JSON.stringify(document)).success).toBe(false)
    }
  })

  test("the printable checksum format is stable for the engine and the CLI", () => {
    expect(DeploymentRecovery.SHEET_DOMAIN).toBe(vectors.domains.recoverySheet)
  })
})
