import type { AnalyzedFile } from "../analysis"
import { extensionOf } from "../language"
import type { Finding } from "../types"
import { finding, type FileRule, type RuleContext } from "./rule"

type Magic = { readonly name: string; readonly test: (bytes: Uint8Array) => boolean }

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  return signature.every((value, index) => bytes[offset + index] === value)
}

const MAGICS: readonly Magic[] = [
  { name: "ELF executable", test: (bytes) => startsWith(bytes, [0x7f, 0x45, 0x4c, 0x46]) },
  { name: "Windows PE executable", test: (bytes) => startsWith(bytes, [0x4d, 0x5a]) && bytes.length > 64 },
  {
    name: "Mach-O executable",
    test: (bytes) =>
      startsWith(bytes, [0xfe, 0xed, 0xfa, 0xce]) ||
      startsWith(bytes, [0xfe, 0xed, 0xfa, 0xcf]) ||
      startsWith(bytes, [0xcf, 0xfa, 0xed, 0xfe]) ||
      startsWith(bytes, [0xce, 0xfa, 0xed, 0xfe]) ||
      startsWith(bytes, [0xca, 0xfe, 0xba, 0xbe]),
  },
  { name: "zip archive", test: (bytes) => startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]) },
  { name: "gzip archive", test: (bytes) => startsWith(bytes, [0x1f, 0x8b]) },
  { name: "7z archive", test: (bytes) => startsWith(bytes, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]) },
  { name: "rar archive", test: (bytes) => startsWith(bytes, [0x52, 0x61, 0x72, 0x21, 0x1a, 0x07]) },
  { name: "xz archive", test: (bytes) => startsWith(bytes, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00]) },
  { name: "bzip2 archive", test: (bytes) => startsWith(bytes, [0x42, 0x5a, 0x68]) },
  { name: "tar archive", test: (bytes) => startsWith(bytes, [0x75, 0x73, 0x74, 0x61, 0x72], 257) },
]

export function binaryKind(bytes: Uint8Array): string | null {
  return MAGICS.find((magic) => magic.test(bytes))?.name ?? null
}

export const forbiddenFiles: FileRule = {
  id: "forbidden-files",
  communityOnly: false,
  needsText: false,
  check: (file: AnalyzedFile, context: RuleContext): Finding[] => {
    const { isForbiddenPath, isForbiddenException } = context.config.matchers
    const named =
      isForbiddenPath(file.path) && !isForbiddenException(file.path)
        ? [
            finding("forbidden-files", file, {
              line: 0,
              message: "this file type must never be committed (secrets, keys, dumps, logs or local databases)",
              match: file.path,
            }),
          ]
        : []
    const kind = file.truncated || file.isText ? null : binaryKind(file.bytes)
    const magic =
      kind === null
        ? []
        : [
            finding("forbidden-files", file, {
              line: 0,
              message: `${kind}; executables and archives need a reviewed allowlist entry`,
              match: kind,
            }),
          ]
    return [...named, ...magic]
  },
}

function mebibytes(bytes: number): string {
  return `${(bytes / 1048576).toFixed(2)} MiB`
}

export const fileSize: FileRule = {
  id: "file-size",
  communityOnly: false,
  needsText: false,
  check: (file: AnalyzedFile, context: RuleContext) => {
    const limits = context.config.files
    const limit = file.isText ? limits.maxTextBytes : limits.maxBinaryBytes
    if (file.size <= limit) return []
    return [
      finding("file-size", file, {
        line: 0,
        message: `${mebibytes(file.size)} is over the ${file.isText ? "text" : "binary"} limit of ${mebibytes(limit)}`,
        match: file.path,
      }),
    ]
  },
}

export const fileLines: FileRule = {
  id: "file-lines",
  communityOnly: false,
  needsText: true,
  check: (file: AnalyzedFile, context: RuleContext) => {
    const limits = context.config.files
    if (file.isGenerated || !limits.lineCountExtensions.includes(extensionOf(file.path))) return []
    const count = file.lineCount()
    if (count <= limits.maxLines) return []
    return [
      finding("file-lines", file, {
        line: 0,
        message: `${count} lines is over the ${limits.maxLines}-line limit; split the file by feature`,
        match: file.path,
      }),
    ]
  },
}
