export namespace Jcs {
  export class CanonicalisationError extends Error {
    constructor(message: string) {
      super(message)
      this.name = "CanonicalisationError"
    }
  }

  function serialiseNumber(value: number): string {
    if (!Number.isFinite(value)) throw new CanonicalisationError("Non-finite numbers cannot be canonicalised")
    return Object.is(value, -0) ? "0" : JSON.stringify(value)
  }

  function compareUtf16(left: string, right: string): number {
    if (left === right) return 0
    return left < right ? -1 : 1
  }

  function serialise(value: unknown, depth: number): string {
    if (depth > 256) throw new CanonicalisationError("Value nesting is too deep to canonicalise")
    if (value === null) return "null"
    if (typeof value === "boolean") return value ? "true" : "false"
    if (typeof value === "number") return serialiseNumber(value)
    if (typeof value === "string") return JSON.stringify(value)
    if (Array.isArray(value)) return `[${value.map((entry) => serialise(entry, depth + 1)).join(",")}]`
    if (typeof value === "object") {
      const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([left], [right]) => compareUtf16(left, right))
      return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${serialise(entry, depth + 1)}`).join(",")}}`
    }
    throw new CanonicalisationError(`Unsupported value type: ${typeof value}`)
  }

  export function canonicalize(value: unknown): string {
    return serialise(value, 0)
  }

  export async function sha256Hex(text: string): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")
  }

  export async function digest(value: unknown): Promise<{ canonical: string; sha256: string }> {
    const canonical = canonicalize(value)
    return { canonical, sha256: await sha256Hex(canonical) }
  }
}
