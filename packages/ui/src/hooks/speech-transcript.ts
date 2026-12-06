export type RecognitionAlternative = { transcript: string }

export type RecognitionResult = {
  0: RecognitionAlternative
  isFinal: boolean
}

const LEADING_PUNCTUATION = /^[,.;!?]/
const ENDS_WITH_WORD = /\S$/

export function joinSpeech(base: string, addition: string): string {
  const piece = addition.trim()
  if (!piece) return base
  if (!base) return piece
  const glue = ENDS_WITH_WORD.test(base) && !LEADING_PUNCTUATION.test(piece) ? " " : ""
  return base + glue + piece
}

const words = (text: string) => {
  const clean = text.trim()
  return clean ? clean.split(/\s+/) : []
}

export function unseenWords(heard: string, hypothesis: string): string {
  const known = words(heard)
  const incoming = words(hypothesis)
  if (incoming.length === 0) return ""
  const diverges = known.some((word, index) => incoming[index] !== word)
  if (diverges) return ""
  return incoming.slice(known.length).join(" ")
}

export function splitResults(results: ArrayLike<RecognitionResult>): { final: string; hypothesis: string } {
  return Array.from(results).reduce(
    (acc, result) => {
      const text = (result[0]?.transcript || "").trim()
      if (!text) return acc
      if (result.isFinal) return { ...acc, final: joinSpeech(acc.final, text) }
      return { ...acc, hypothesis: text }
    },
    { final: "", hypothesis: "" },
  )
}

export type InterimStep = { kind: "show"; suffix: string } | { kind: "hold"; shrink: string }

export function nextInterimStep(suffix: string, shown: string, shrink: string | undefined): InterimStep {
  const shrinking = suffix ? !!shown && suffix.length < shown.length : !!shown
  if (!shrinking || shrink === suffix) return { kind: "show", suffix }
  return { kind: "hold", shrink: suffix }
}
