const FNV1A_SEED = 2166136261
const FNV1A_MULTIPLIER = 16777619

export function contentHash(text: string): string | undefined {
  if (text.length === 0) return undefined
  let state = FNV1A_SEED
  for (let position = 0; position < text.length; position += 1) {
    state = Math.imul(state ^ text.charCodeAt(position), FNV1A_MULTIPLIER)
  }
  return (state >>> 0).toString(36)
}
