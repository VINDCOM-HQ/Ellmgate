export type TextHit = {
  readonly index: number
  readonly length: number
  readonly message: string
  readonly value: string
}

export function luhnValid(digits: string): boolean {
  if (!/^\d+$/.test(digits)) return false
  const total = [...digits].reverse().reduce((sum, char, position) => {
    const value = Number(char)
    if (position % 2 === 0) return sum + value
    const doubled = value * 2
    return sum + (doubled > 9 ? doubled - 9 : doubled)
  }, 0)
  return total % 10 === 0
}

const IIN =
  /^(?:4\d{12}(?:\d{3}){0,2}|5[1-5]\d{14}|2(?:2[2-9]\d|[3-6]\d{2}|7[01]\d|720)\d{12}|3[47]\d{13}|3(?:0[0-5]|[68]\d)\d{11,16}|6(?:011|5\d{2}|4[4-9]\d)\d{12,15}|35(?:2[89]|[3-8]\d)\d{12,15}|62\d{14,17})$/

export function hasCardIin(digits: string): boolean {
  return IIN.test(digits)
}

const PAN_CANDIDATE = /(?<![\w.\-/#])(\d(?:[ -]?\d){12,18})(?![\w.\-/])/g
const TRACK_ONE = /%B\d{13,19}\^[A-Za-z /.'-]{2,26}\^\d{4}/g
const TRACK_TWO = /;\d{13,19}=\d{4}\d*\?/g

export function cardHits(text: string, testPans: ReadonlySet<string>): TextHit[] {
  const pans = [...text.matchAll(PAN_CANDIDATE)].flatMap((match) => {
    const raw = match[1] ?? ""
    const digits = raw.replace(/[ -]/g, "")
    if (digits.length < 13 || digits.length > 19) return []
    if (/^(\d)\1+$/.test(digits) || testPans.has(digits)) return []
    if (!hasCardIin(digits) || !luhnValid(digits)) return []
    return [
      {
        index: match.index ?? 0,
        length: raw.length,
        message: `possible card number (Luhn-valid, IIN ${digits.slice(0, 4)}); use a published test PAN`,
        value: digits,
      },
    ]
  })
  const tracks = [...text.matchAll(TRACK_ONE), ...text.matchAll(TRACK_TWO)].map((match) => ({
    index: match.index ?? 0,
    length: match[0].length,
    message: "possible magnetic-stripe track data",
    value: match[0],
  }))
  return [...pans, ...tracks]
}
