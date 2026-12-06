import { readFile, writeFile } from "node:fs/promises"
import { parseArgs } from "node:util"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { DeploymentRecovery } from "@vindcom/platform-core/security/deployment-recovery"

export type ToolIo = {
  readonly readFile: (path: string) => Promise<string>
  readonly writeNewFile: (path: string, content: string) => Promise<void>
  readonly stdout: (line: string) => void
  readonly stderr: (line: string) => void
}

const USAGE = [
  "Usage:",
  "  recovery-key-tool inspect --sheet <recovery-key.json>",
  "  recovery-key-tool endorse --sheet <recovery-key.json> --request <dr-restore-request.json> --out <dr-restore.json>",
  "  recovery-key-tool endorse --sheet <recovery-key.json> --deployment-id <uuid> --signing-key <kid:publicKey> --out <dr-restore.json>",
  "  recovery-key-tool rotate --sheet <recovery-key.json> --out-sheet <new-recovery-key.json> --out-proof <rotation-proof.json>",
].join("\n")

const OPTIONS = {
  sheet: { type: "string" },
  request: { type: "string" },
  "deployment-id": { type: "string" },
  "signing-key": { type: "string" },
  out: { type: "string" },
  "out-sheet": { type: "string" },
  "out-proof": { type: "string" },
} as const

type Values = Partial<Record<keyof typeof OPTIONS, string>>

class UsageError extends Error {}
class ToolError extends Error {}

const SHEET_FAILURES: Record<DeploymentRecovery.SheetFailure, string> = {
  malformed: "The recovery key file is not a valid Ellmgate recovery key.",
  checksum: "The recovery key checksum does not match; check the file for transcription errors.",
  "key-mismatch": "The recovery key's private and public halves do not match.",
}

export const defaultIo: ToolIo = {
  readFile: (path) => readFile(path, "utf8"),
  writeNewFile: (path, content) => writeFile(path, content, { mode: 0o600, flag: "wx" }),
  stdout: (line) => process.stdout.write(`${line}\n`),
  stderr: (line) => process.stderr.write(`${line}\n`),
}

function required(values: Values, name: keyof typeof OPTIONS): string {
  const value = values[name]
  if (!value) throw new UsageError(`Missing --${name}`)
  return value
}

async function read(io: ToolIo, path: string, label: string): Promise<string> {
  try {
    return await io.readFile(path)
  } catch {
    throw new ToolError(`Could not read the ${label} file.`)
  }
}

async function write(io: ToolIo, path: string, value: unknown, label: string): Promise<void> {
  try {
    await io.writeNewFile(path, `${JSON.stringify(value, null, 2)}\n`)
  } catch {
    throw new ToolError(`Could not create the ${label} file; it must not already exist.`)
  }
}

async function loadSheet(io: ToolIo, values: Values): Promise<DeploymentRecovery.Sheet> {
  const parsed = await DeploymentRecovery.parseSheet(await read(io, required(values, "sheet"), "recovery key"))
  if (!parsed.ok) throw new ToolError(SHEET_FAILURES[parsed.reason])
  return parsed.sheet
}

async function loadRequest(io: ToolIo, path: string, sheet: DeploymentRecovery.Sheet) {
  const parsed = DeploymentRecovery.parseRestoreRequest(await read(io, path, "restore request"))
  if (!parsed.success) throw new ToolError("The restore request is not a valid Ellmgate restore request.")
  if (parsed.data.deploymentId !== sheet.deploymentId) {
    throw new ToolError("The restore request names a different deployment than the recovery key.")
  }
  if (parsed.data.recovery.kid !== sheet.kid || parsed.data.recovery.publicKey !== sheet.publicKey) {
    throw new ToolError("The restore request names a different recovery key than this one.")
  }
  return { deploymentId: parsed.data.deploymentId, signingKey: parsed.data.signingKey }
}

function manualTarget(values: Values) {
  const deploymentId = required(values, "deployment-id")
  const signingKey = ConfigSignature.parsePinnedKey(required(values, "signing-key"))
  if (!DeploymentRecovery.DeploymentId.safeParse(deploymentId).success) {
    throw new ToolError("The deployment id must be a lowercase UUID.")
  }
  if (!signingKey) throw new ToolError("The signing key must be written as kid:publicKey.")
  return { deploymentId, signingKey }
}

async function endorse(io: ToolIo, values: Values): Promise<void> {
  const out = required(values, "out")
  if (!values.request && !values["deployment-id"]) throw new UsageError("Give --request or --deployment-id")
  const sheet = await loadSheet(io, values)
  const target = values.request ? await loadRequest(io, values.request, sheet) : manualTarget(values)
  const endorsement = await DeploymentRecovery.endorseSigningKey({
    sheet,
    deploymentId: target.deploymentId,
    subject: target.signingKey,
  }).catch((error: unknown) => {
    if (!(error instanceof DeploymentRecovery.RecoveryError)) throw error
    throw new ToolError(
      error.reason === "deployment-mismatch"
        ? "The deployment id does not match the recovery key."
        : "The signing key is not valid for endorsement.",
    )
  })
  const restore: DeploymentRecovery.RestoreFile = {
    type: DeploymentRecovery.RESTORE_FILE_TYPE,
    v: 1,
    deploymentId: target.deploymentId,
    recovery: DeploymentRecovery.publicKeyOf(sheet),
    endorsement,
  }
  await write(io, out, restore, "restore")
  io.stdout(`Endorsed signing key ${target.signingKey.kid} for deployment ${target.deploymentId}.`)
  io.stdout("Copy the restore file to the console host as DR_RESTORE_FILE and restart the console.")
}

async function inspect(io: ToolIo, values: Values): Promise<void> {
  const sheet = await loadSheet(io, values)
  io.stdout(`Deployment ID:   ${sheet.deploymentId}`)
  io.stdout(`Recovery key ID: ${sheet.kid}`)
  io.stdout(`Public key:      ${sheet.publicKey}`)
  io.stdout(`Checksum:        ${sheet.checksum} (verified)`)
}

async function rotate(io: ToolIo, values: Values): Promise<void> {
  const outSheet = required(values, "out-sheet")
  const outProof = required(values, "out-proof")
  const sheet = await loadSheet(io, values)
  const rotated = await DeploymentRecovery.rotate(sheet)
  await write(io, outSheet, rotated.sheet, "new recovery key")
  await write(io, outProof, { action: "rotate", rotation: rotated.link }, "rotation proof")
  io.stdout(`New recovery key ${rotated.sheet.kid} written. Store it offline before submitting the proof.`)
  io.stdout("Submit the rotation proof as the owner (Encryption page or POST /api/v1/settings/recovery-key).")
}

const COMMANDS: Record<string, (io: ToolIo, values: Values) => Promise<void>> = { endorse, inspect, rotate }

export async function runRecoveryKeyTool(argv: readonly string[], io: ToolIo = defaultIo): Promise<number> {
  try {
    const [command, ...rest] = argv
    const run = command ? COMMANDS[command] : undefined
    if (!run) throw new UsageError("Unknown command")
    const parsed = (() => {
      try {
        return parseArgs({ args: [...rest], options: OPTIONS, strict: true, allowPositionals: false })
      } catch {
        throw new UsageError("Unknown or malformed option")
      }
    })()
    await run(io, parsed.values as Values)
    return 0
  } catch (error) {
    if (error instanceof UsageError) {
      io.stderr(`${error.message}\n${USAGE}`)
      return 2
    }
    io.stderr(error instanceof ToolError ? error.message : "The recovery key tool failed.")
    return 1
  }
}

if (import.meta.main) {
  process.exitCode = await runRecoveryKeyTool(process.argv.slice(2))
}
