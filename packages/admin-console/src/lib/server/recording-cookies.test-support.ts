import type { Cookies } from "@sveltejs/kit"

export type CookieOptions = Parameters<Cookies["set"]>[2]

export type CookieOperation =
  | { readonly kind: "set"; readonly name: string; readonly value: string; readonly options: CookieOptions }
  | { readonly kind: "delete"; readonly name: string; readonly options: CookieOptions }

export interface RecordingCookies extends Cookies {
  readonly operations: () => readonly CookieOperation[]
  readonly deletes: () => readonly Extract<CookieOperation, { kind: "delete" }>[]
  readonly sets: () => readonly Extract<CookieOperation, { kind: "set" }>[]
}

export function createRecordingCookies(initial: Readonly<Record<string, string>> = {}): RecordingCookies {
  let jar: ReadonlyMap<string, string> = new Map(Object.entries(initial))
  let operations: readonly CookieOperation[] = []

  const record = (operation: CookieOperation): void => {
    operations = [...operations, operation]
  }

  return {
    operations: () => operations,
    deletes: () => operations.filter((op): op is Extract<CookieOperation, { kind: "delete" }> => op.kind === "delete"),
    sets: () => operations.filter((op): op is Extract<CookieOperation, { kind: "set" }> => op.kind === "set"),
    get: (name) => jar.get(name),
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: (name, value, options) => {
      jar = new Map([...jar, [name, value]])
      record({ kind: "set", name, value, options })
    },
    delete: (name, options) => {
      jar = new Map([...jar].filter(([key]) => key !== name))
      record({ kind: "delete", name, options })
    },
    serialize: (name, value) => `${name}=${value}`,
    parse: (header) => {
      const [pair = ""] = header.split(";")
      const separator = pair.indexOf("=")
      return { name: pair.slice(0, separator).trim(), value: pair.slice(separator + 1).trim() }
    },
  }
}
