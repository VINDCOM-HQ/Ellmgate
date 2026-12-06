import { describe, expect, it } from "bun:test"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { DeploymentRecovery } from "@vindcom/platform-core/security/deployment-recovery"
import { stateNeedles } from "../runner/leaks"
import type { ApiResult } from "./console-client"
import { freshState } from "./state"
import { NO_RECOVERY_KEY, ROTATIONS_PATH, recoveryPrivateKey, rotateRecoveryKey, sheetFromSetup } from "./recovery-key"

const DEPLOYMENT = "0b6f8c1e-4d2a-4f7b-9a51-2c3d4e5f6a70"

function reply(status: number, errorCode: string | null = null): ApiResult {
  return { status, body: {}, location: null, errorCode, headers: {} }
}

describe("stack recovery key", () => {
  it("keeps the sheet the console returns once at first-run setup, and nothing when it returns none", async () => {
    const sheet = await DeploymentRecovery.generateSheet(DEPLOYMENT)
    const kept = sheetFromSetup({ data: { recovery: sheet, recoveryPending: false } })
    expect(kept === null ? null : JSON.parse(kept)).toEqual(sheet)
    expect(sheetFromSetup({ data: { recovery: null, recoveryPending: true } })).toBeNull()
    expect(sheetFromSetup({ error: { code: "conflict" } })).toBeNull()
  })

  it("signs a rotation with the current key, sends it with the owner step-up and keeps the successor", async () => {
    const current = await DeploymentRecovery.generateSheet(DEPLOYMENT)
    const calls: { method: string; path: string; body: unknown }[] = []
    const rotated = await rotateRecoveryKey({
      client: {
        call: async (method, path, body) => {
          calls.push({ method, path, body })
          return reply(200)
        },
      },
      stored: JSON.stringify(current),
      ownerPassword: "owner-password-for-the-test",
    })
    const sent = calls[0]
    expect(calls.length).toBe(1)
    expect(sent?.method).toBe("POST")
    expect(sent?.path).toBe(ROTATIONS_PATH)
    const body = sent?.body as { rotation: ConfigSignature.Link; password: string }
    expect(body.password).toBe("owner-password-for-the-test")
    expect(body.rotation.endorsedBy).toBe(current.kid)
    expect(body.rotation.kid).toBe(rotated.kid)
    expect(
      await DeploymentRecovery.verifyRotation({
        deploymentId: DEPLOYMENT,
        current: DeploymentRecovery.publicKeyOf(current),
        link: body.rotation,
      }),
    ).toBe(true)
    const successor = await DeploymentRecovery.parseSheet(rotated.sheet)
    expect(successor.ok && successor.sheet.kid).toBe(rotated.kid)
  })

  it("fails with the console's refusal, and without a kept key before sending anything", async () => {
    const current = await DeploymentRecovery.generateSheet(DEPLOYMENT)
    const refused = rotateRecoveryKey({
      client: { call: async () => reply(403, "invalid_rotation_proof") },
      stored: JSON.stringify(current),
      ownerPassword: "x",
    })
    await expect(refused).rejects.toThrow("403 invalid_rotation_proof")
    await expect(
      rotateRecoveryKey({ client: { call: async () => reply(200) }, stored: undefined, ownerPassword: "x" }),
    ).rejects.toThrow(NO_RECOVERY_KEY)
  })

  it("scrubs and scans for the kept recovery private key", async () => {
    const sheet = await DeploymentRecovery.generateSheet(DEPLOYMENT)
    const base = freshState({})
    const state = { ...base, secrets: { ...base.secrets, recoveryKey: JSON.stringify(sheet) } }
    expect(recoveryPrivateKey(state.secrets.recoveryKey)).toBe(sheet.privateKey)
    expect(stateNeedles(state)).toContainEqual({ label: "the deployment recovery key", value: sheet.privateKey })
    expect(stateNeedles(base).some((needle) => needle.label === "the deployment recovery key")).toBe(false)
    expect(recoveryPrivateKey("not json")).toBeNull()
  })
})
