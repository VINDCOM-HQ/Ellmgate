import { beforeEach, describe, expect, it } from "bun:test"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { DeploymentRecovery } from "@vindcom/platform-core/security/deployment-recovery"
import vectors from "../../platform-core/src/security/config-signature-fixtures/recovery-vectors.json"
import { runRecoveryKeyTool, type ToolIo } from "./recovery-key-tool"

const SHEET_PATH = "/offline/recovery.json"
const files = new Map<string, string>()
const out: string[] = []
const err: string[] = []

const io: ToolIo = {
  readFile: async (path) => {
    const value = files.get(path)
    if (value === undefined) throw new Error("ENOENT")
    return value
  },
  writeNewFile: async (path, content) => {
    if (files.has(path)) throw new Error("EEXIST")
    files.set(path, content)
  },
  stdout: (line) => out.push(line),
  stderr: (line) => err.push(line),
}

const signingKeyArg = `${vectors.keys.restoredSigning.kid}:${vectors.keys.restoredSigning.publicKey}`

function request(overrides: Partial<DeploymentRecovery.RestoreRequest> = {}): string {
  return JSON.stringify({
    type: DeploymentRecovery.RESTORE_REQUEST_TYPE,
    v: 1,
    deploymentId: vectors.deploymentId,
    recovery: vectors.keys.recovery,
    signingKey: vectors.keys.restoredSigning,
    ...overrides,
  })
}

function allOutput(): string {
  const written = [...files.entries()].filter(([path]) => path !== SHEET_PATH).map(([, value]) => value)
  return [...out, ...err, ...written].join("\n")
}

beforeEach(() => {
  files.clear()
  out.length = 0
  err.length = 0
  files.set(SHEET_PATH, JSON.stringify(vectors.recoverySheet))
})

describe("recovery key tool: endorse", () => {
  it("reproduces the frozen endorsement from the deployment id and signing key", async () => {
    const code = await runRecoveryKeyTool(
      [
        "endorse",
        "--sheet",
        SHEET_PATH,
        "--deployment-id",
        vectors.deploymentId,
        "--signing-key",
        signingKeyArg,
        "--out",
        "/out/restore.json",
      ],
      io,
    )
    expect(code).toBe(0)
    const restore = DeploymentRecovery.parseRestoreFile(files.get("/out/restore.json")!)
    expect(restore.success).toBe(true)
    if (!restore.success) return
    expect(restore.data.endorsement).toEqual(vectors.links.recoveryEndorsement)
    expect(restore.data.recovery).toEqual(vectors.keys.recovery)
    expect(restore.data.deploymentId).toBe(vectors.deploymentId)
    expect(
      await ConfigSignature.verifyLink(
        "recovery",
        vectors.deploymentId,
        restore.data.endorsement!,
        vectors.keys.recovery.publicKey,
      ),
    ).toBe(true)
  })

  it("endorses the signing key named in a restore request", async () => {
    files.set("/in/request.json", request())
    const code = await runRecoveryKeyTool(
      ["endorse", "--sheet", SHEET_PATH, "--request", "/in/request.json", "--out", "/out/restore.json"],
      io,
    )
    expect(code).toBe(0)
    expect(JSON.parse(files.get("/out/restore.json")!).endorsement).toEqual(vectors.links.recoveryEndorsement)
  })

  it("refuses a request for another deployment or another recovery key", async () => {
    files.set("/in/foreign.json", request({ deploymentId: vectors.foreignDeploymentId }))
    files.set("/in/other-recovery.json", request({ recovery: vectors.keys.foreignRecovery }))
    for (const path of ["/in/foreign.json", "/in/other-recovery.json"]) {
      const code = await runRecoveryKeyTool(
        ["endorse", "--sheet", SHEET_PATH, "--request", path, "--out", "/out/x.json"],
        io,
      )
      expect(code).toBe(1)
    }
    expect(files.has("/out/x.json")).toBe(false)
  })

  it("refuses a deployment id that does not match the sheet", async () => {
    const code = await runRecoveryKeyTool(
      [
        "endorse",
        "--sheet",
        SHEET_PATH,
        "--deployment-id",
        vectors.foreignDeploymentId,
        "--signing-key",
        signingKeyArg,
        "--out",
        "/out/x.json",
      ],
      io,
    )
    expect(code).toBe(1)
    expect(files.has("/out/x.json")).toBe(false)
  })

  it("refuses a signing key whose id does not match its bytes", async () => {
    const code = await runRecoveryKeyTool(
      [
        "endorse",
        "--sheet",
        SHEET_PATH,
        "--deployment-id",
        vectors.deploymentId,
        "--signing-key",
        `${vectors.keys.oldSigning.kid}:${vectors.keys.restoredSigning.publicKey}`,
        "--out",
        "/out/x.json",
      ],
      io,
    )
    expect(code).toBe(1)
  })

  it("refuses a sheet with a bad checksum without echoing the private key", async () => {
    files.set(SHEET_PATH, JSON.stringify({ ...vectors.recoverySheet, checksum: "0000-0000-0000-0000" }))
    const code = await runRecoveryKeyTool(
      [
        "endorse",
        "--sheet",
        SHEET_PATH,
        "--deployment-id",
        vectors.deploymentId,
        "--signing-key",
        signingKeyArg,
        "--out",
        "/out/x.json",
      ],
      io,
    )
    expect(code).toBe(1)
    expect(err.join("\n")).toContain("checksum")
    expect(allOutput()).not.toContain(vectors.recoverySheet.privateKey.slice(20))
  })

  it("never overwrites an existing output file", async () => {
    files.set("/out/restore.json", "existing")
    const code = await runRecoveryKeyTool(
      [
        "endorse",
        "--sheet",
        SHEET_PATH,
        "--deployment-id",
        vectors.deploymentId,
        "--signing-key",
        signingKeyArg,
        "--out",
        "/out/restore.json",
      ],
      io,
    )
    expect(code).toBe(1)
    expect(files.get("/out/restore.json")).toBe("existing")
  })
})

describe("recovery key tool: inspect and rotate", () => {
  it("inspect prints only public fields", async () => {
    expect(await runRecoveryKeyTool(["inspect", "--sheet", SHEET_PATH], io)).toBe(0)
    const printed = out.join("\n")
    expect(printed).toContain(vectors.deploymentId)
    expect(printed).toContain(vectors.keys.recovery.kid)
    expect(printed).not.toContain(vectors.recoverySheet.privateKey)
  })

  it("rotate writes a new sheet and a proof the console accepts", async () => {
    const code = await runRecoveryKeyTool(
      ["rotate", "--sheet", SHEET_PATH, "--out-sheet", "/out/new-sheet.json", "--out-proof", "/out/proof.json"],
      io,
    )
    expect(code).toBe(0)
    const next = await DeploymentRecovery.parseSheet(files.get("/out/new-sheet.json")!)
    expect(next.ok).toBe(true)
    if (!next.ok) return
    const proof = JSON.parse(files.get("/out/proof.json")!)
    expect(proof.action).toBe("rotate")
    expect(proof.rotation.kid).toBe(next.sheet.kid)
    expect(
      await DeploymentRecovery.verifyRotation({
        deploymentId: vectors.deploymentId,
        current: vectors.keys.recovery,
        link: proof.rotation,
      }),
    ).toBe(true)
    expect(files.get("/out/proof.json")).not.toContain(next.sheet.privateKey)
  })

  it("unknown commands and missing arguments fail with usage", async () => {
    expect(await runRecoveryKeyTool(["explode"], io)).toBe(2)
    expect(await runRecoveryKeyTool(["endorse", "--sheet", SHEET_PATH], io)).toBe(2)
    expect(await runRecoveryKeyTool(["inspect", "--sheet", SHEET_PATH, "--surprise", "x"], io)).toBe(2)
    expect(err.join("\n")).toContain("Usage")
  })
})
