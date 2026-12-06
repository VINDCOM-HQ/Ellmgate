import { readFileSync } from "node:fs"

const OFFSET_TEXT = /^\s*(\d{1,15})\s*$/

export function readStackOffsetMs(file: string | undefined, read: (path: string) => string = readText): number {
  if (file === undefined || file.length === 0) return 0
  try {
    const digits = OFFSET_TEXT.exec(read(file))?.[1]
    return digits === undefined ? 0 : Number(digits)
  } catch {
    return 0
  }
}

export function stackNow(file: string | undefined, systemMs: () => number = Date.now): () => number {
  return () => systemMs() + readStackOffsetMs(file)
}

function readText(path: string): string {
  return readFileSync(path, "utf8")
}
