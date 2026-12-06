import type { TextHit } from "./cards"

const KEYWORD_WINDOW = 60

function weightedSum(digits: string, weights: readonly number[]): number {
  return [...digits].reduce((sum, char, index) => sum + Number(char) * (weights[index] ?? 0), 0)
}

export function tfnValid(digits: string): boolean {
  if (digits.length === 9) return weightedSum(digits, [1, 4, 3, 7, 5, 8, 6, 9, 10]) % 11 === 0
  if (digits.length === 8) return weightedSum(digits, [10, 7, 8, 4, 6, 3, 5, 1]) % 11 === 0
  return false
}

export function medicareValid(digits: string): boolean {
  if (!/^[2-6]\d{9,10}$/.test(digits)) return false
  return weightedSum(digits.slice(0, 8), [1, 3, 7, 9, 1, 3, 7, 9]) % 10 === Number(digits[8])
}

export function ibanValid(raw: string): boolean {
  const compact = raw.replace(/\s/g, "").toUpperCase()
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{8,30}$/.test(compact)) return false
  const rearranged = `${compact.slice(4)}${compact.slice(0, 4)}`
  const numeric = [...rearranged].map((char) => (/\d/.test(char) ? char : String(char.charCodeAt(0) - 55))).join("")
  const remainder = [...numeric].reduce((acc, char) => (acc * 10 + Number(char)) % 97, 0)
  return remainder === 1
}

function nearKeyword(text: string, index: number, keyword: RegExp): boolean {
  const window = text.slice(Math.max(0, index - KEYWORD_WINDOW), index + KEYWORD_WINDOW)
  return keyword.test(window)
}

const TFN_CANDIDATE = /(?<![\w-])\d{3}[ -]?\d{3}[ -]?\d{2,3}(?![\w-])/g
const MEDICARE_CANDIDATE = /(?<![\w-])[2-6]\d{3}[ -]?\d{5}[ -]?\d(?:[ /-]?\d)?(?![\w-])/g
const IBAN_CANDIDATE = /(?<![\w-])[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,4})?(?![\w-])/g

export function nationalIdHits(text: string, testIbans: ReadonlySet<string>): TextHit[] {
  const tfns = [...text.matchAll(TFN_CANDIDATE)].flatMap((match) => {
    const digits = match[0].replace(/[ -]/g, "")
    if (!tfnValid(digits) || !nearKeyword(text, match.index ?? 0, /\b(?:tfn|tax file)/i)) return []
    return [{ index: match.index ?? 0, length: match[0].length, message: "possible tax file number", value: digits }]
  })
  const medicare = [...text.matchAll(MEDICARE_CANDIDATE)].flatMap((match) => {
    const digits = match[0].replace(/[ /-]/g, "")
    if (!medicareValid(digits) || !nearKeyword(text, match.index ?? 0, /medicare/i)) return []
    return [{ index: match.index ?? 0, length: match[0].length, message: "possible Medicare number", value: digits }]
  })
  const ibans = [...text.matchAll(IBAN_CANDIDATE)].flatMap((match) => {
    const compact = match[0].replace(/\s/g, "")
    if (testIbans.has(compact) || !ibanValid(compact) || !nearKeyword(text, match.index ?? 0, /\biban\b/i)) return []
    return [{ index: match.index ?? 0, length: match[0].length, message: "possible IBAN", value: compact }]
  })
  return [...tfns, ...medicare, ...ibans]
}
