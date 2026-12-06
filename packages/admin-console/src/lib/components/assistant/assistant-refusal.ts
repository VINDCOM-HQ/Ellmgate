import { ConsoleApiError } from "#lib/console-fetch.ts"

const ASSISTANT_REFUSAL_TEXT: Readonly<Record<string, string>> = {
  assistant_not_configured: "The console assistant is not set up yet. An administrator must assign it a persona.",
  assistant_misconfigured: "The console assistant persona is missing, turned off or set up incorrectly.",
  assistant_no_permission: "You do not have access to the console assistant.",
  assistant_no_model: "The console assistant has no model you can use right now.",
}

export function assistantRefusalText(error: unknown): string | null {
  if (!(error instanceof ConsoleApiError) || error.code === null) return null
  return Object.hasOwn(ASSISTANT_REFUSAL_TEXT, error.code) ? (ASSISTANT_REFUSAL_TEXT[error.code] ?? null) : null
}
