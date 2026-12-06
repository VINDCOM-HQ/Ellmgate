export namespace SetupForm {
  export const MIN_PASSWORD_LENGTH = 12
  export const MAX_PASSWORD_LENGTH = 128

  export type Fields = {
    readonly setupCode: string
    readonly email: string
    readonly password: string
    readonly confirm: string
  }

  function passwordLength(password: string): number {
    return Array.from(password.normalize("NFC")).length
  }

  function lengthIssue(password: string): "too_short" | "too_long" | null {
    const length = passwordLength(password)
    if (length < MIN_PASSWORD_LENGTH) return "too_short"
    if (length > MAX_PASSWORD_LENGTH) return "too_long"
    return null
  }

  export function passwordNote(password: string): string | null {
    if (password.length === 0) return null
    const issue = lengthIssue(password)
    if (issue === "too_short") return `Use at least ${MIN_PASSWORD_LENGTH} characters.`
    if (issue === "too_long") return `Use at most ${MAX_PASSWORD_LENGTH} characters.`
    return null
  }

  export function issue(fields: Fields): string | null {
    const length = lengthIssue(fields.password)
    if (length === "too_short") return `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`
    if (length === "too_long") return `Password must be at most ${MAX_PASSWORD_LENGTH} characters.`
    if (fields.password !== fields.confirm) return "Passwords do not match."
    return null
  }

  export function canSubmit(fields: Fields, submitting: boolean): boolean {
    return !submitting && fields.setupCode.trim().length > 0 && fields.email.length > 0 && issue(fields) === null
  }
}
