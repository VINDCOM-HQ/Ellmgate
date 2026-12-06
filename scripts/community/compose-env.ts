const ENV_KEY_LINE = /^#?\s*([A-Z][A-Z0-9_]*)=/

export type ComposeVariable = {
  readonly name: string
  readonly required: boolean
}

function withoutEscapedReferences(composeText: string): string {
  return composeText.replaceAll("$${", "$$_")
}

export function composeVariables(composeText: string): ComposeVariable[] {
  const text = withoutEscapedReferences(composeText)
  const required = new Set([...text.matchAll(/\$\{([A-Z][A-Z0-9_]*):\?/g)].map((match) => match[1] ?? ""))
  const names = new Set([...text.matchAll(/\$\{([A-Z][A-Z0-9_]*)/g)].map((match) => match[1] ?? ""))
  return [...names]
    .filter((name) => name.length > 0)
    .sort()
    .map((name) => ({ name, required: required.has(name) }))
}

export function envExampleKeys(envText: string): string[] {
  const keys = envText
    .split(/\r?\n/)
    .map((line) => ENV_KEY_LINE.exec(line)?.[1])
    .filter((key): key is string => typeof key === "string")
  return [...new Set(keys)].sort()
}

function commentBlockAbove(lines: readonly string[], index: number): string[] {
  const above = lines.slice(0, index).reverse()
  const end = above.findIndex((line) => !line.startsWith("#") || ENV_KEY_LINE.test(line))
  return (end === -1 ? above : above.slice(0, end)).reverse()
}

export function requiredKeysWithoutMarker(envText: string, requiredNames: readonly string[]): string[] {
  const lines = envText.split(/\r?\n/)
  return requiredNames.filter((name) => {
    const index = lines.findIndex((line) => line.startsWith(`${name}=`))
    if (index === -1) return true
    return !commentBlockAbove(lines, index).some((line) => line.includes("REQUIRED"))
  })
}
