type PlainRecord = Record<string, unknown>

const isPlainRecord = (value: unknown): value is PlainRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value)

export function cloneJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value))
}

export function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function overlayRecord(base: PlainRecord, incoming: PlainRecord): PlainRecord {
  return Object.fromEntries([
    ...Object.entries(base),
    ...Object.entries(incoming).map(([field, next]) => [
      field,
      field in base ? mergeWithDefaults(base[field], next) : next,
    ]),
  ])
}

export function mergeWithDefaults(defaults: unknown, stored: unknown): unknown {
  if (stored === undefined) return defaults
  if (stored === null) return null
  if (Array.isArray(defaults)) return Array.isArray(stored) ? stored : defaults
  if (isPlainRecord(defaults)) return isPlainRecord(stored) ? overlayRecord(defaults, stored) : defaults
  return stored
}

export type Reviser = (raw: string) => string

export function createReviser(defaults: unknown): Reviser {
  return (raw) => {
    const parsed = tryParseJson(raw)
    if (parsed === undefined) return raw
    return JSON.stringify(mergeWithDefaults(defaults, parsed))
  }
}
