import { mkdir } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { createScratchDir, removeScratchDir, type ScratchDir } from "./scratch-dir"

export function trustedChainBase(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "..", "node_modules", ".cache", "ellmgate-trusted-chain")
}

async function underBase<T>(action: () => Promise<T>): Promise<T> {
  const saved = process.env.TMPDIR
  process.env.TMPDIR = trustedChainBase()
  try {
    return await action()
  } finally {
    if (saved === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = saved
  }
}

export async function createTrustedChainScratchDir(prefix: string): Promise<ScratchDir> {
  await mkdir(trustedChainBase(), { recursive: true, mode: 0o755 })
  return underBase(() => createScratchDir(prefix))
}

export async function removeTrustedChainScratchDir(dir: ScratchDir | undefined): Promise<void> {
  await underBase(() => removeScratchDir(dir))
}
