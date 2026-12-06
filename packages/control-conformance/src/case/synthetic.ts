import { randomInt } from "node:crypto"

const UPPER = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
const BASE32 = `${UPPER}234567`
const ALNUM = `${UPPER}abcdefghijklmnopqrstuvwxyz0123456789`
const URL_SAFE = `${ALNUM}-_`

function draw(alphabet: string, length: number): string {
  return Array.from({ length }, () => alphabet.charAt(randomInt(alphabet.length))).join("")
}

export const SYNTHETIC_KINDS = ["aws_access_key", "github_pat", "openai_key", "anthropic_key", "canary"] as const

export type SyntheticKind = (typeof SYNTHETIC_KINDS)[number]

export function isSyntheticKind(value: string): value is SyntheticKind {
  return SYNTHETIC_KINDS.some((kind) => kind === value)
}

export function synthesise(kind: SyntheticKind): string {
  switch (kind) {
    case "aws_access_key":
      return `AKIA${draw(BASE32, 16)}`
    case "github_pat":
      return `ghp_${draw(ALNUM, 36)}`
    case "openai_key":
      return `sk-proj-${draw(URL_SAFE, 48)}`
    case "anthropic_key":
      return `sk-ant-api03-${draw(URL_SAFE, 93)}AA`
    case "canary":
      return `canary-${draw(ALNUM, 24).toLowerCase()}`
  }
}
