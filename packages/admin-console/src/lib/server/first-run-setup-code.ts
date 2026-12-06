import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import { FIRST_RUN_SETUP_CODE_LOG_PREFIX } from "./first-run-setup-code-format"

const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
const BITS_PER_SYMBOL = 5
const GROUP_SIZE = 4
const MAX_CANDIDATE_LENGTH = 256

export const FIRST_RUN_SETUP_CODE_BYTES = 20
export const FIRST_RUN_SETUP_CODE_ENTROPY_BITS = FIRST_RUN_SETUP_CODE_BYTES * 8

type CodeSource = "none" | "generated" | "preset"

type CodeState = { readonly digest: Buffer | null; readonly source: CodeSource }

const EMPTY_STATE: CodeState = { digest: null, source: "none" }

let state: CodeState = EMPTY_STATE

export type SetupCodeLog = (line: string) => void

export type SetupCodeBootDeps = {
  readonly setupOpen: () => Promise<boolean>
  readonly presetToken: () => string | undefined
  readonly log: SetupCodeLog
}

export namespace FirstRunSetupCode {
  export function encode(bytes: Uint8Array): string {
    const symbols: string[] = []
    let buffer = 0
    let bits = 0
    for (const byte of bytes) {
      buffer = ((buffer << 8) | byte) & 0xffff
      bits += 8
      while (bits >= BITS_PER_SYMBOL) {
        bits -= BITS_PER_SYMBOL
        symbols.push(CROCKFORD_ALPHABET.charAt((buffer >> bits) & 0x1f))
      }
    }
    if (bits > 0) symbols.push(CROCKFORD_ALPHABET.charAt((buffer << (BITS_PER_SYMBOL - bits)) & 0x1f))
    return symbols.join("")
  }

  export function group(symbols: string): string {
    const groups: string[] = []
    for (let index = 0; index < symbols.length; index += GROUP_SIZE) {
      groups.push(symbols.slice(index, index + GROUP_SIZE))
    }
    return groups.join("-")
  }

  export function generate(): string {
    return group(encode(randomBytes(FIRST_RUN_SETUP_CODE_BYTES)))
  }

  export function normalise(input: string): string {
    return input.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1")
  }

  export function digestOf(code: string): Buffer {
    return createHash("sha256").update(normalise(code), "utf8").digest()
  }

  export function issueGenerated(log: SetupCodeLog): void {
    const code = generate()
    state = { digest: digestOf(code), source: "generated" }
    log(
      `${FIRST_RUN_SETUP_CODE_LOG_PREFIX} ${code} Enter it at /setup. It is valid until setup completes or the console restarts.`,
    )
  }

  export function issuePreset(token: string, log: SetupCodeLog): void {
    state = { digest: digestOf(token), source: "preset" }
    log("First-run setup is waiting for the code preset in ADMIN_SETUP_TOKEN. Enter it at /setup.")
  }

  export function matches(candidate: unknown): boolean {
    const digest = state.digest
    if (digest === null) return false
    if (typeof candidate !== "string" || candidate.length === 0 || candidate.length > MAX_CANDIDATE_LENGTH) {
      return false
    }
    return timingSafeEqual(digestOf(candidate), digest)
  }

  export function active(): boolean {
    return state.digest !== null
  }

  export function source(): CodeSource {
    return state.source
  }

  export function storedDigestHex(): string | null {
    return state.digest === null ? null : state.digest.toString("hex")
  }

  export function invalidate(): void {
    state = EMPTY_STATE
  }

  export async function prepareAtBoot(deps: SetupCodeBootDeps): Promise<void> {
    invalidate()
    const preset = deps.presetToken()
    if (!(await deps.setupOpen())) return
    if (preset !== undefined && preset.length > 0) {
      issuePreset(preset, deps.log)
      return
    }
    issueGenerated(deps.log)
  }
}
