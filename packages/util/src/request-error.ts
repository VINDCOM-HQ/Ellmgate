type Bag = Readonly<Record<string, unknown>>

function isBag(value: unknown): value is Bag {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined
}

function field(value: unknown, ...path: readonly string[]): unknown {
  return path.reduce<unknown>((current, key) => (isBag(current) ? current[key] : undefined), value)
}

export function requestErrorCode(error: unknown): string | undefined {
  return text(field(error, "error", "code")) ?? text(field(error, "data", "code"))
}

export function requestErrorMessage(error: unknown, fallback: string): string {
  return (
    text(field(error, "error", "message")) ??
    text(field(error, "data", "message")) ??
    text(field(error, "message")) ??
    fallback
  )
}
