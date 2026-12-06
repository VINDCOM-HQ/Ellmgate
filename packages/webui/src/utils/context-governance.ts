export const CONTEXT_OVERFLOW_CODE = "context_length_exceeded"
export const CONTEXT_OVERFLOW_MESSAGE =
  "This conversation is too long for the selected model. Compact it or start a new session."
export const COMPACTED_NOTICE = "Earlier messages were summarised to make room."

export function isContextOverflowCode(code: unknown): boolean {
  return code === CONTEXT_OVERFLOW_CODE
}
