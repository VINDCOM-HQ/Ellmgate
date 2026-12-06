import { randomBytes } from "node:crypto"
import { open, rename, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { DeploymentRecovery } from "@vindcom/platform-core/security/deployment-recovery"

export type RestoreFileResult =
  | { readonly ok: true; readonly file: DeploymentRecovery.RestoreFile }
  | { readonly ok: false; readonly reason: "unreadable-file" | "invalid-file" }

async function readBounded(path: string): Promise<string | null> {
  try {
    const handle = await open(path, "r")
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > DeploymentRecovery.MAX_DOCUMENT_BYTES) return null
      return await handle.readFile({ encoding: "utf8" })
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}

export async function readRestoreFile(path: string): Promise<RestoreFileResult> {
  const text = await readBounded(path)
  if (text === null) return { ok: false, reason: "unreadable-file" }
  const parsed = DeploymentRecovery.parseRestoreFile(text)
  return parsed.success ? { ok: true, file: parsed.data } : { ok: false, reason: "invalid-file" }
}

export async function writeRestoreRequest(path: string, request: DeploymentRecovery.RestoreRequest): Promise<void> {
  const temporary = join(dirname(path), `.dr-restore-request-${randomBytes(8).toString("hex")}.tmp`)
  try {
    await writeFile(temporary, `${JSON.stringify(request, null, 2)}\n`, { mode: 0o600, flag: "wx" })
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}
