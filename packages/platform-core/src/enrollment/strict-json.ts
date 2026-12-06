export namespace StrictJson {
  export type Violation = "too-large" | "invalid-json" | "duplicate-key" | "non-integer-number"

  export type Result =
    | { readonly ok: true; readonly value: unknown }
    | { readonly ok: false; readonly violation: Violation }

  type ObjectFrame = { readonly keys: Set<string>; expectingKey: boolean }
  type Frame = ObjectFrame | null

  const NUMBER_CHARACTER = /[-+0-9.eE]/
  const NON_INTEGER = /[.eE]/

  function stringEnd(text: string, start: number): number {
    let index = start + 1
    while (text[index] !== '"') index += text[index] === "\\" ? 2 : 1
    return index
  }

  function numberEnd(text: string, start: number): number {
    let index = start
    while (index < text.length && NUMBER_CHARACTER.test(text[index] ?? "")) index += 1
    return index
  }

  function scan(text: string): Violation | null {
    const stack: Frame[] = []
    let index = 0
    while (index < text.length) {
      const character = text[index] ?? ""
      const top = stack.at(-1) ?? null
      if (character === '"') {
        const end = stringEnd(text, index)
        if (top && top.expectingKey) {
          const key = String(JSON.parse(text.slice(index, end + 1)))
          if (top.keys.has(key)) return "duplicate-key"
          top.keys.add(key)
          top.expectingKey = false
        }
        index = end + 1
        continue
      }
      if (character === "-" || (character >= "0" && character <= "9")) {
        const end = numberEnd(text, index)
        if (NON_INTEGER.test(text.slice(index, end))) return "non-integer-number"
        index = end
        continue
      }
      if (character === "{") stack.push({ keys: new Set(), expectingKey: true })
      if (character === "[") stack.push(null)
      if (character === "}" || character === "]") stack.pop()
      if (character === "," && top) top.expectingKey = true
      index += 1
    }
    return null
  }

  export function parse(text: string, maxBytes: number): Result {
    if (new TextEncoder().encode(text).length > maxBytes) return { ok: false, violation: "too-large" }
    let value: unknown
    try {
      value = JSON.parse(text)
    } catch {
      return { ok: false, violation: "invalid-json" }
    }
    const violation = scan(text)
    return violation ? { ok: false, violation } : { ok: true, value }
  }
}
