export const EMBEDDING_DIMENSIONS = 1536

const GRAM = 3
const FNV_OFFSET = 0x811c9dc5
const FNV_PRIME = 0x01000193
const DECIMALS = 1_000_000

function fnv1a(text: string): number {
  return [...text].reduce((hash, character) => {
    const mixed = (hash ^ (character.codePointAt(0) ?? 0)) >>> 0
    return Math.imul(mixed, FNV_PRIME) >>> 0
  }, FNV_OFFSET)
}

export function trigrams(text: string): string[] {
  const words = text
    .toLowerCase()
    .normalize("NFKC")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0)
  return words.flatMap((word) => {
    const padded = [..." ", ...word, ..." "]
    return padded.length < GRAM
      ? []
      : padded.slice(0, padded.length - GRAM + 1).map((_, at) => padded.slice(at, at + GRAM).join(""))
  })
}

function weights(text: string): ReadonlyMap<number, number> {
  const signed = trigrams(text).map((gram) => ({
    slot: fnv1a(gram) % EMBEDDING_DIMENSIONS,
    sign: (fnv1a(`${gram}#sign`) & 1) === 0 ? 1 : -1,
  }))
  const grouped = Map.groupBy(signed, (entry) => entry.slot)
  return new Map([...grouped].map(([slot, entries]) => [slot, entries.reduce((total, entry) => total + entry.sign, 0)]))
}

export function embeddingVector(text: string): number[] {
  const slots = weights(text)
  const norm = Math.sqrt([...slots.values()].reduce((total, value) => total + value * value, 0))
  if (norm === 0) {
    return Array.from({ length: EMBEDDING_DIMENSIONS }, (_, index) => (index === 0 ? 1 : 0))
  }
  return Array.from(
    { length: EMBEDDING_DIMENSIONS },
    (_, index) => Math.round(((slots.get(index) ?? 0) / norm) * DECIMALS) / DECIMALS,
  )
}

export function cosine(left: readonly number[], right: readonly number[]): number {
  const dot = left.reduce((total, value, index) => total + value * (right[index] ?? 0), 0)
  const size = (vector: readonly number[]) => Math.sqrt(vector.reduce((total, value) => total + value * value, 0))
  const scale = size(left) * size(right)
  return scale === 0 ? 0 : dot / scale
}
