type PromptPlaceholderInput = {
  mode: "normal" | "shell"
  commentCount: number
  example: string
  t: (key: string, params?: Record<string, string>) => string
}

export const PROMPT_EXAMPLE_COUNT = 12

export const PLACEHOLDER_ROTATE_MS = 6500

export function promptExampleKey(index: number): string {
  const slot = ((index % PROMPT_EXAMPLE_COUNT) + PROMPT_EXAMPLE_COUNT) % PROMPT_EXAMPLE_COUNT
  return `compose.idea.${slot + 1}`
}

export function promptPlaceholder(input: PromptPlaceholderInput): string {
  if (input.mode === "shell") return input.t("compose.hint.shell")
  if (input.commentCount === 1) return input.t("compose.hint.reviewNote")
  if (input.commentCount > 1) return input.t("compose.hint.reviewNotes")
  return input.t("compose.hint.default", { example: input.example })
}
