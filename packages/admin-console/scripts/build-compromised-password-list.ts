import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"
import { CompromisedPasswordList } from "../src/lib/server/compromised-password-list"

const PACKAGE_ROOT = fileURLToPath(new URL("..", import.meta.url))
const CONTROL_CHARACTER = /\p{Cc}/u
const REPLACEMENT_CHARACTER = String.fromCodePoint(0xfffd)
const BYTE_ORDER_MARK = String.fromCodePoint(0xfeff)
const LINE_BREAK = /\r?\n/

const USAGE = [
  "Usage:",
  "  bun run scripts/build-compromised-password-list.ts <source.txt> [--out <compromised-passwords.sha256.bin>]",
].join("\n")

export interface BuildResult {
  readonly bytes: Uint8Array
  readonly selected: number
  readonly entries: number
}

export interface RunIo {
  readonly expectedSha256: string
  readonly stdout: (line: string) => void
  readonly stderr: (line: string) => void
}

class SourceMismatchError extends Error {}

function codePointLength(value: string): number {
  return Array.from(value).length
}

function candidateOf(line: string): string | null {
  if (line.includes(REPLACEMENT_CHARACTER) || CONTROL_CHARACTER.test(line)) return null
  const normalised = line.normalize("NFC")
  const length = codePointLength(normalised)
  const inRange = length >= CompromisedPasswordListBuild.MIN_LENGTH && length <= CompromisedPasswordListBuild.MAX_LENGTH
  return inRange ? normalised : null
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex")
}

export namespace CompromisedPasswordListBuild {
  export const SECLISTS_COMMIT = "10a38f6cbe8ed6b89d55348756eff7486cd0f0ea"
  export const SOURCE_PATH = "Passwords/Common-Credentials/xato-net-10-million-passwords-1000000.txt"
  export const SOURCE_URL = `https://raw.githubusercontent.com/danielmiessler/SecLists/${SECLISTS_COMMIT}/${SOURCE_PATH}`
  export const SOURCE_SHA256 = "424a3e03a17df0a2bc2b3ca749d81b04e79d59cb7aeec8876a5a3f308d0caf51"
  export const MIN_LENGTH = 12
  export const MAX_LENGTH = 128
  export const MAX_ENTRIES = 100_000
  export const DEFAULT_OUTPUT_PATH = join(PACKAGE_ROOT, CompromisedPasswordList.ASSET_RELATIVE_PATH)

  export function selectPasswords(text: string, limit: number): string[] {
    const seen = new Set<string>()
    const lines = (text.startsWith(BYTE_ORDER_MARK) ? text.slice(BYTE_ORDER_MARK.length) : text).split(LINE_BREAK)
    for (const line of lines) {
      if (seen.size >= limit) break
      const candidate = candidateOf(line)
      if (candidate !== null) seen.add(candidate)
    }
    return [...seen]
  }

  export function build(source: Uint8Array, options: { expectedSha256: string; limit: number }): BuildResult {
    const actual = sha256Hex(source)
    if (actual !== options.expectedSha256.toLowerCase()) {
      throw new SourceMismatchError(`Source SHA-256 ${actual} does not match the pinned ${options.expectedSha256}`)
    }
    const text = new TextDecoder("utf-8", { fatal: false }).decode(source)
    const selected = selectPasswords(text, options.limit)
    const bytes = CompromisedPasswordList.encode(selected)
    return { bytes, selected: selected.length, entries: bytes.byteLength / CompromisedPasswordList.ENTRY_BYTES }
  }

  export function run(argv: readonly string[], io: RunIo): number {
    const parsed = parseArgs({
      args: [...argv],
      options: { out: { type: "string" } },
      allowPositionals: true,
      strict: false,
    })
    const sourcePath = parsed.positionals[0]
    if (!sourcePath) {
      io.stderr(USAGE)
      return 2
    }
    const outPath = typeof parsed.values.out === "string" ? parsed.values.out : DEFAULT_OUTPUT_PATH
    try {
      const result = build(new Uint8Array(readFileSync(sourcePath)), {
        expectedSha256: io.expectedSha256,
        limit: MAX_ENTRIES,
      })
      mkdirSync(dirname(outPath), { recursive: true })
      writeFileSync(outPath, result.bytes)
      io.stdout(`selected=${result.selected} entries=${result.entries} sha256=${sha256Hex(result.bytes)}`)
      return 0
    } catch (error) {
      io.stderr(error instanceof Error ? error.message : "Compromised password list build failed")
      return 1
    }
  }
}

if (import.meta.main) {
  process.exitCode = CompromisedPasswordListBuild.run(process.argv.slice(2), {
    expectedSha256: CompromisedPasswordListBuild.SOURCE_SHA256,
    stdout: (line) => process.stdout.write(`${line}\n`),
    stderr: (line) => process.stderr.write(`${line}\n`),
  })
}
