export function resolvePluginNamesForSend(
  invokedPluginNames: readonly string[],
  knownPluginNames: readonly string[],
): string[] {
  const canonicalByLower = new Map(knownPluginNames.map((name) => [name.toLowerCase(), name]))
  const out: string[] = []
  const seen = new Set<string>()
  for (const name of invokedPluginNames) {
    const resolved = canonicalByLower.get(name.trim().toLowerCase())
    if (!resolved) continue
    const key = resolved.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(resolved)
  }
  return out
}
