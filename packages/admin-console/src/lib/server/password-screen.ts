import { COMPROMISED_BASE_WORDS, COMPROMISED_PASSWORDS } from "#lib/server/compromised-passwords.ts"
import { CompromisedPasswordList, type CompromisedPasswordLookup } from "#lib/server/compromised-password-list.ts"
import { logger } from "#lib/server/server-logger.ts"

const LEET_SUBSTITUTIONS: Readonly<Record<string, string>> = {
  "@": "a",
  "4": "a",
  $: "s",
  "5": "s",
  "0": "o",
  "1": "i",
  "!": "i",
  "3": "e",
  "7": "t",
}

const MIN_CONTEXT_TOKEN_LENGTH = 4
const REPETITION_PATTERN = /^(.{1,4})\1{2,}$/su
const EDGE_NOISE_PATTERN = /^[^\p{L}]+|[^\p{L}]+$/gu
const NON_ALPHANUMERIC_PATTERN = /[^\p{L}\p{N}]/gu

function deLeet(value: string): string {
  return Array.from(value, (char) => LEET_SUBSTITUTIONS[char] ?? char).join("")
}

function alphanumeric(value: string): string {
  return value.replace(NON_ALPHANUMERIC_PATTERN, "")
}

function normaliseForList(value: string): string {
  return CompromisedPasswordList.normalise(value)
}

function baseWord(value: string): string {
  return alphanumeric(deLeet(value.toLowerCase().replace(EDGE_NOISE_PATTERN, "")))
}

const NORMALISED_COMPROMISED = new Set(COMPROMISED_PASSWORDS.map(normaliseForList))
const NORMALISED_BASE_WORDS = new Set(COMPROMISED_BASE_WORDS.map(normaliseForList))

const defaultListLoader = CompromisedPasswordList.cachedLoader({
  resolvePath: CompromisedPasswordList.defaultAssetPath,
  log: logger,
})

function alphabetSize(chars: readonly string[]): number | null {
  if (chars.every((char) => char >= "0" && char <= "9")) return 10
  if (chars.every((char) => char >= "a" && char <= "z")) return 26
  return null
}

function isSequential(value: string): boolean {
  const chars = Array.from(value.toLowerCase())
  const size = alphabetSize(chars)
  if (size === null || chars.length < 3) return false
  const steps = chars
    .slice(1)
    .map((char, index) => (char.charCodeAt(0) - (chars[index] ?? char).charCodeAt(0) + size) % size)
  const first = steps[0]
  return (first === 1 || first === size - 1) && steps.every((step) => step === first)
}

function isRepetitive(value: string): boolean {
  return REPETITION_PATTERN.test(value.toLowerCase())
}

function isCompromised(password: string, list: CompromisedPasswordLookup | null): boolean {
  return (
    NORMALISED_COMPROMISED.has(normaliseForList(password)) ||
    (list?.has(password) ?? false) ||
    NORMALISED_BASE_WORDS.has(baseWord(password)) ||
    isRepetitive(password) ||
    isSequential(password)
  )
}

function contextTokens(email: string): string[] {
  const normalised = email.trim().toLowerCase()
  if (!normalised.includes("@")) return []
  const localPart = normalised.split("@")[0] ?? ""
  return [normalised, localPart].filter((token) => token.length >= MIN_CONTEXT_TOKEN_LENGTH)
}

function containsAccountContext(password: string, email: string): boolean {
  const lowered = password.toLowerCase()
  return contextTokens(email).some((token) => lowered.includes(token))
}

export namespace PasswordScreen {
  export const COMPROMISED_MESSAGE =
    "This password is too common or is on a list of compromised passwords. Choose a different password."
  export const CONTEXT_MESSAGE = "The password must not contain your email address. Choose a different password."

  export type ListSource = () => Promise<CompromisedPasswordLookup | null>
  export type Context = { readonly email?: string }

  export interface Screen {
    rejectionReason(password: string, context?: Context): Promise<string | null>
  }

  export function create(listSource: ListSource): Screen {
    return {
      async rejectionReason(password: string, context: Context = {}): Promise<string | null> {
        const normalised = password.normalize("NFC")
        if (isCompromised(normalised, await listSource())) return COMPROMISED_MESSAGE
        if (context.email && containsAccountContext(normalised, context.email)) return CONTEXT_MESSAGE
        return null
      },
    }
  }

  const defaultScreen = create(() => defaultListLoader.get())

  export function preload(): void {
    defaultListLoader.preload()
  }

  export function rejectionReason(password: string, context: Context = {}): Promise<string | null> {
    return defaultScreen.rejectionReason(password, context)
  }
}
