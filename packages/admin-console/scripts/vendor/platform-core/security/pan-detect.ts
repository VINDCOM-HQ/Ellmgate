export namespace PanDetect {
  export type Kind = "payment_card_number" | "card_track1" | "card_track2"

  export type Span = { readonly kind: Kind; readonly start: number; readonly end: number }

  export const MIN_PAN_DIGITS = 13
  export const MAX_PAN_DIGITS = 19

  const CANDIDATE = /(?<![\dA-Za-z])\d(?:[ -]?\d){12,18}(?![\dA-Za-z])/g
  const TRACK1 = /%?B\d{13,19}\^[^^\n]{2,26}\^\d{7}[^?\s]{0,79}\??/g
  const TRACK2 = /;?\d{13,19}=\d{7}\d{0,30}\??/g

  const IIN_RANGES: readonly (readonly [number, number, number])[] = [
    [1, 4, 4],
    [2, 51, 55],
    [4, 2221, 2720],
    [2, 34, 34],
    [2, 37, 37],
    [3, 300, 305],
    [2, 36, 36],
    [2, 38, 39],
    [4, 3528, 3589],
    [2, 50, 50],
    [2, 56, 69],
  ]

  export function digitsOf(text: string): string {
    return text.replace(/[ -]/g, "")
  }

  export function hasIssuerPrefix(digits: string): boolean {
    return IIN_RANGES.some(([length, low, high]) => {
      const prefix = Number(digits.slice(0, length))
      return digits.length >= length && prefix >= low && prefix <= high
    })
  }

  export function passesLuhn(digits: string): boolean {
    let sum = 0
    let double = false
    for (let index = digits.length - 1; index >= 0; index -= 1) {
      const digit = digits.charCodeAt(index) - 48
      if (digit < 0 || digit > 9) return false
      const value = double ? digit * 2 : digit
      sum += value > 9 ? value - 9 : value
      double = !double
    }
    return sum % 10 === 0
  }

  function hasConsistentSeparators(candidate: string): boolean {
    return !(candidate.includes(" ") && candidate.includes("-"))
  }

  export function isLikelyPan(candidate: string): boolean {
    const digits = digitsOf(candidate)
    return (
      digits.length >= MIN_PAN_DIGITS &&
      digits.length <= MAX_PAN_DIGITS &&
      hasConsistentSeparators(candidate) &&
      hasIssuerPrefix(digits) &&
      passesLuhn(digits)
    )
  }

  function trackSpans(text: string, regex: RegExp, kind: Kind): Span[] {
    return [...text.matchAll(regex)]
      .filter((match) => {
        const pan = /\d{13,19}/.exec(match[0])?.[0] ?? ""
        return hasIssuerPrefix(pan) && passesLuhn(pan)
      })
      .map((match) => ({ kind, start: match.index ?? 0, end: (match.index ?? 0) + match[0].length }))
  }

  function panSpans(text: string): Span[] {
    return [...text.matchAll(CANDIDATE)]
      .filter((match) => isLikelyPan(match[0]))
      .map((match) => ({
        kind: "payment_card_number" as const,
        start: match.index ?? 0,
        end: (match.index ?? 0) + match[0].length,
      }))
  }

  function merge(spans: readonly Span[]): Span[] {
    const sorted = [...spans].sort((left, right) => left.start - right.start || right.end - left.end)
    return sorted.reduce<Span[]>((kept, span) => {
      const last = kept[kept.length - 1]
      return last && span.start < last.end ? kept : [...kept, span]
    }, [])
  }

  export function scan(text: string): Span[] {
    if (text.length < MIN_PAN_DIGITS) return []
    return merge([
      ...trackSpans(text, TRACK1, "card_track1"),
      ...trackSpans(text, TRACK2, "card_track2"),
      ...panSpans(text),
    ])
  }

  export function redact(text: string): string {
    const spans = scan(text)
    if (spans.length === 0) return text
    const pieces: string[] = []
    let cursor = 0
    for (const span of spans) {
      pieces.push(text.slice(cursor, span.start), `[REDACTED:${span.kind}]`)
      cursor = span.end
    }
    pieces.push(text.slice(cursor))
    return pieces.join("")
  }
}
