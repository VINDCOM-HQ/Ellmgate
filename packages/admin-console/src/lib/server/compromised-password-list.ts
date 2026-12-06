import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const NON_ALPHANUMERIC_PATTERN = /[^\p{L}\p{N}]/gu
const MAX_ANCESTOR_DEPTH = 8

export type AssetReader = (path: string) => Promise<Uint8Array>

export interface CompromisedPasswordLookup {
  readonly size: number
  has(password: string): boolean
}

function entryOf(password: string): Buffer | null {
  const normalised = CompromisedPasswordList.normalise(password)
  if (normalised.length === 0) return null
  return createHash("sha256").update(normalised).digest().subarray(0, CompromisedPasswordList.ENTRY_BYTES)
}

async function readAsset(path: string): Promise<Uint8Array> {
  return new Uint8Array(await readFile(path))
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT"
}

function ancestorsOf(start: string): string[] {
  const parent = dirname(start)
  return [start, ...(parent === start ? [] : ancestorsOf(parent))]
}

function sortedLookup(bytes: Uint8Array): CompromisedPasswordLookup {
  const entryBytes = CompromisedPasswordList.ENTRY_BYTES
  const table = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const size = table.length / entryBytes
  return {
    size,
    has(password: string): boolean {
      const needle = entryOf(password)
      if (needle === null) return false
      let low = 0
      let high = size - 1
      while (low <= high) {
        const middle = (low + high) >>> 1
        const order = table.compare(needle, 0, entryBytes, middle * entryBytes, (middle + 1) * entryBytes)
        if (order === 0) return true
        if (order > 0) high = middle - 1
        else low = middle + 1
      }
      return false
    },
  }
}

export namespace CompromisedPasswordList {
  export const ENTRY_BYTES = 8
  export const ASSET_RELATIVE_PATH = join("assets", "compromised-passwords.sha256.bin")

  export function normalise(password: string): string {
    return password.normalize("NFC").toLowerCase().replace(NON_ALPHANUMERIC_PATTERN, "")
  }

  export function encode(passwords: readonly string[]): Uint8Array {
    const entries = passwords.map(entryOf).filter((entry): entry is Buffer => entry !== null)
    const unique = new Map(entries.map((entry) => [entry.toString("hex"), entry] as const))
    const sorted = [...unique.values()].sort(Buffer.compare)
    return new Uint8Array(Buffer.concat(sorted))
  }

  export function fromBytes(bytes: Uint8Array): CompromisedPasswordLookup {
    if (bytes.byteLength % ENTRY_BYTES !== 0) throw new Error("Compromised password list asset is truncated")
    return sortedLookup(bytes)
  }

  export interface LoaderLog {
    info(message: string, context: Record<string, unknown>): void
    warn(message: string, context: Record<string, unknown>): void
    error(message: string, context: Record<string, unknown>): void
  }

  export interface LoaderInput {
    readonly resolvePath: () => string
    readonly log: LoaderLog
    readonly read?: AssetReader
  }

  export interface CachedLoader {
    preload(): void
    get(): Promise<CompromisedPasswordLookup | null>
  }

  export async function load(path: string, read: AssetReader = readAsset): Promise<CompromisedPasswordLookup | null> {
    try {
      return fromBytes(await read(path))
    } catch (error) {
      if (isMissingFile(error)) return null
      throw error
    }
  }

  async function loadLogged(input: LoaderInput): Promise<CompromisedPasswordLookup | null> {
    const path = input.resolvePath()
    try {
      const list = await load(path, input.read)
      if (list === null) {
        input.log.warn("Compromised password list asset not found; using the built-in list", {
          event: "password_screen.list_missing",
          path,
        })
        return null
      }
      input.log.info("Compromised password list loaded", { event: "password_screen.list_loaded", entries: list.size })
      return list
    } catch (error) {
      input.log.error("Compromised password list asset could not be loaded; using the built-in list", {
        event: "password_screen.list_unreadable",
        error,
      })
      return null
    }
  }

  export function cachedLoader(input: LoaderInput): CachedLoader {
    let inFlight: Promise<CompromisedPasswordLookup | null> | undefined
    const get = (): Promise<CompromisedPasswordLookup | null> => {
      inFlight ??= loadLogged(input)
      return inFlight
    }
    return {
      get,
      preload: () => {
        void get()
      },
    }
  }

  export function locateAsset(startDirs: readonly string[]): string | null {
    const candidates = startDirs.flatMap((start) =>
      ancestorsOf(start)
        .slice(0, MAX_ANCESTOR_DEPTH)
        .map((dir) => join(dir, ASSET_RELATIVE_PATH)),
    )
    return candidates.find((candidate) => existsSync(candidate)) ?? null
  }

  export function defaultAssetPath(): string {
    const configured = process.env.COMPROMISED_PASSWORD_LIST_PATH?.trim()
    if (configured) return configured
    const moduleDir = dirname(fileURLToPath(import.meta.url))
    return locateAsset([moduleDir, process.cwd()]) ?? join(process.cwd(), ASSET_RELATIVE_PATH)
  }
}
