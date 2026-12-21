import { createScratchDirSync, removeScratchDirSync } from "../../platform-core/src/testing/scratch-dir"

function withScratchRoot<T>(root: string, operation: () => T): T {
  const setting = process.platform === "win32" ? "TEMP" : "TMPDIR"
  const previous = process.env[setting]
  process.env[setting] = root
  try {
    return operation()
  } finally {
    if (previous === undefined) delete process.env[setting]
    else process.env[setting] = previous
  }
}

export function createPreviewScratch(root: string) {
  const scratch = withScratchRoot(root, () => createScratchDirSync("cef-preview-test"))
  return { path: scratch.path, remove: () => withScratchRoot(root, () => removeScratchDirSync(scratch)) }
}
