export type SettingRowCopy = {
  readonly label: string
  readonly help: string
  readonly details?: readonly string[]
}

export type SettingRowIds = {
  readonly help: string
  readonly details: string
  readonly error: string
  readonly describedBy: string
}

export function settingRowIds(controlId: string, hasError: boolean): SettingRowIds {
  const help = `${controlId}-help`
  const error = `${controlId}-error`
  return {
    help,
    details: `${controlId}-details`,
    error,
    describedBy: hasError ? `${help} ${error}` : help,
  }
}

const SENTENCE_BREAK = /[.!?]\s+\S/

export function isSingleSentence(text: string): boolean {
  const trimmed = text.trim()
  return trimmed.length > 0 && /[.!?]$/.test(trimmed) && !SENTENCE_BREAK.test(trimmed)
}

export function learnMoreLabel(expanded: boolean): string {
  return expanded ? "Show less" : "Learn more"
}
