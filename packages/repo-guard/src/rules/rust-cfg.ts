export type CfgPredicate =
  | { readonly kind: "option"; readonly name: string; readonly value: string | null }
  | { readonly kind: "call"; readonly name: string; readonly args: readonly CfgPredicate[] }

type Parsed = { readonly predicate: CfgPredicate; readonly next: number }

const TOKEN = /\s*(?:([A-Za-z_][A-Za-z0-9_]*)|"((?:[^"\\]|\\.)*)"|([(),=]))/y
const TEST_FEATURE_WORDS = new Set(["test", "tests", "testing"])

function tokenize(text: string): string[] | null {
  const tokens: string[] = []
  const token = new RegExp(TOKEN.source, "y")
  while (token.lastIndex < text.length) {
    if (/^\s*$/.test(text.slice(token.lastIndex))) break
    const match = token.exec(text)
    if (match === null) return null
    const [, ident, literal, punct] = match
    if (ident !== undefined) tokens.push(ident)
    if (literal !== undefined) tokens.push(`"${literal}`)
    if (punct !== undefined) tokens.push(punct)
  }
  return tokens
}

function parseArgs(tokens: readonly string[], from: number): { args: CfgPredicate[]; next: number } | null {
  const args: CfgPredicate[] = []
  let cursor = from
  while (tokens[cursor] !== ")") {
    const parsed = parsePredicate(tokens, cursor)
    if (parsed === null) return null
    args.push(parsed.predicate)
    cursor = parsed.next
    if (tokens[cursor] === ",") cursor += 1
    else if (tokens[cursor] !== ")") return null
  }
  return { args, next: cursor + 1 }
}

function parsePredicate(tokens: readonly string[], from: number): Parsed | null {
  const name = tokens[from]
  if (name === undefined || !/^[A-Za-z_]/.test(name)) return null
  const following = tokens[from + 1]
  if (following === "(") {
    const parsed = parseArgs(tokens, from + 2)
    return parsed === null ? null : { predicate: { kind: "call", name, args: parsed.args }, next: parsed.next }
  }
  if (following === "=") {
    const value = tokens[from + 2]
    if (value === undefined || !value.startsWith('"')) return null
    return { predicate: { kind: "option", name, value: value.slice(1) }, next: from + 3 }
  }
  return { predicate: { kind: "option", name, value: null }, next: from + 1 }
}

export function parseCfgPredicate(text: string): CfgPredicate | null {
  const tokens = tokenize(text)
  if (tokens === null) return null
  const parsed = parsePredicate(tokens, 0)
  return parsed !== null && parsed.next === tokens.length ? parsed.predicate : null
}

function isTestFeature(predicate: CfgPredicate): boolean {
  if (predicate.kind !== "option" || predicate.name !== "feature" || predicate.value === null) return false
  return predicate.value.split(/[-_]/).some((word) => TEST_FEATURE_WORDS.has(word))
}

export function isTestOnlyCfg(predicate: CfgPredicate): boolean {
  if (predicate.kind === "option") return predicate.name === "test" && predicate.value === null
  if (predicate.name === "all") return predicate.args.some(isTestOnlyCfg)
  if (predicate.name === "any") {
    return predicate.args.some(isTestOnlyCfg) && predicate.args.every((arg) => isTestOnlyCfg(arg) || isTestFeature(arg))
  }
  return false
}

export function isTestOnlyCfgText(text: string): boolean {
  const predicate = parseCfgPredicate(text)
  return predicate !== null && isTestOnlyCfg(predicate)
}
