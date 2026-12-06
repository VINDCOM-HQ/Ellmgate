import { z } from "zod"

export const CODE_CHALLENGE_METHOD = "S256"

const MIN_VERIFIER_LENGTH = 43
const MAX_VERIFIER_LENGTH = 128
const MIN_VERIFIER_BYTES = 32
const MAX_VERIFIER_BYTES = 96
const DEFAULT_VERIFIER_BYTES = 32
const UNRESERVED_ALPHABET = /^[A-Za-z0-9\-._~]+$/

export const CodeVerifierSchema = z
  .string()
  .min(MIN_VERIFIER_LENGTH)
  .max(MAX_VERIFIER_LENGTH)
  .regex(UNRESERVED_ALPHABET)

export type CodeVerifier = z.infer<typeof CodeVerifierSchema>

export type CodeChallengeMethod = typeof CODE_CHALLENGE_METHOD

export interface PkcePair {
  readonly codeVerifier: string
  readonly codeChallenge: string
  readonly codeChallengeMethod: CodeChallengeMethod
}

export function generateCodeVerifier(entropyBytes: number = DEFAULT_VERIFIER_BYTES): string {
  if (!Number.isInteger(entropyBytes) || entropyBytes < MIN_VERIFIER_BYTES || entropyBytes > MAX_VERIFIER_BYTES) {
    throw new Error(
      `PKCE code verifier entropy must be an integer between ${MIN_VERIFIER_BYTES} and ${MAX_VERIFIER_BYTES} bytes`,
    )
  }
  return base64UrlEncode(crypto.getRandomValues(new Uint8Array(entropyBytes)))
}

export function isValidCodeVerifier(verifier: string): boolean {
  return CodeVerifierSchema.safeParse(verifier).success
}

export async function generateCodeChallenge(verifier: string): Promise<string> {
  const parsed = CodeVerifierSchema.safeParse(verifier)
  if (!parsed.success) {
    throw new Error(
      `PKCE code verifier must be ${MIN_VERIFIER_LENGTH}-${MAX_VERIFIER_LENGTH} unreserved characters per RFC 7636 section 4.1`,
    )
  }
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(parsed.data))
  return base64UrlEncode(new Uint8Array(digest))
}

export async function createPkcePair(entropyBytes: number = DEFAULT_VERIFIER_BYTES): Promise<PkcePair> {
  const codeVerifier = generateCodeVerifier(entropyBytes)
  const codeChallenge = await generateCodeChallenge(codeVerifier)
  return { codeVerifier, codeChallenge, codeChallengeMethod: CODE_CHALLENGE_METHOD }
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = ""
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}
