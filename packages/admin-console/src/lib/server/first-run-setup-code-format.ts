export const FIRST_RUN_SETUP_CODE_LOG_PREFIX = "First-run setup code:"

export const FIRST_RUN_SETUP_CODE_LOG_PATTERN = /First-run setup code: [0-9A-Z]{4}(?:-[0-9A-Z]{4})+/g

export const FIRST_RUN_SETUP_CODE_LOG_REDACTED = "First-run setup code: [REDACTED]"

export function redactFirstRunSetupCode(text: string): string {
  return text.replace(FIRST_RUN_SETUP_CODE_LOG_PATTERN, FIRST_RUN_SETUP_CODE_LOG_REDACTED)
}
