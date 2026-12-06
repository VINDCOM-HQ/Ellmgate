import { isKnownTextPath, type AnalyzedFile } from "../analysis"
import type { Finding } from "../types"
import { finding, type FileRule, type RuleContext } from "./rule"

const ALLOWED: ReadonlySet<number> = new Set([0x09, 0x0a, 0x0c, 0x0d])

function isControl(byte: number): boolean {
  return (byte < 0x20 && !ALLOWED.has(byte)) || byte === 0x7f
}

function hex(byte: number): string {
  return `0x${byte.toString(16).padStart(2, "0").toUpperCase()}`
}

export function controlByteFindings(file: AnalyzedFile): Finding[] {
  const found: Finding[] = []
  let line = 1
  let lastReportedLine = 0
  for (const byte of file.bytes) {
    if (byte === 0x0a) {
      line += 1
      continue
    }
    if (isControl(byte) && line !== lastReportedLine) {
      lastReportedLine = line
      found.push(
        finding("control-bytes", file, {
          line,
          message: `raw control byte ${hex(byte)} in a text file; write it as an escape sequence such as \\u0000`,
          match: hex(byte),
        }),
      )
    }
  }
  return found
}

export const controlBytes: FileRule = {
  id: "control-bytes",
  communityOnly: false,
  needsText: false,
  check: (file: AnalyzedFile, context: RuleContext) =>
    !file.truncated && isKnownTextPath(file.path, context.config) ? controlByteFindings(file) : [],
}
