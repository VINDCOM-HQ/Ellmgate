export function valueAt(source: unknown, path: readonly string[]): unknown {
  return path.reduce<unknown>((node, key) => {
    if (typeof node !== "object" || node === null || Array.isArray(node)) return undefined
    return Object.prototype.hasOwnProperty.call(node, key) ? Reflect.get(node, key) : undefined
  }, source)
}

export function parseJsonOrNull(text: string | null): unknown {
  if (text === null) return null
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
