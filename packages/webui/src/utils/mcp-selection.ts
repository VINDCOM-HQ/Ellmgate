export type McpSelection = {
  mcpNames: string[]
  text: string
}

const MCP_LINE = /^MCP:\s*([a-zA-Z0-9_-]+)\s*$/i

export function extractMcpSelections(input: string, knownMcpNames: readonly string[]): McpSelection {
  const canonicalByLower = new Map(knownMcpNames.map((n) => [n.toLowerCase(), n]))
  const mcpNames: string[] = []
  const seen = new Set<string>()

  const pushMcp = (canonical: string) => {
    const key = canonical.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    mcpNames.push(canonical)
  }

  const lines = input.split("\n")
  let i = 0
  for (; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim()
    const m = MCP_LINE.exec(trimmed)
    if (!m) break
    const canonical = canonicalByLower.get(m[1]!.toLowerCase())
    if (!canonical) break
    pushMcp(canonical)
  }

  const rest = lines.slice(i).join("\n").trim()
  return { mcpNames, text: rest }
}

export function stripMcpLines(input: string): string {
  const lines = input.split("\n")
  const kept = lines.filter((line) => !MCP_LINE.test(line.trim()))
  return kept.join("\n").trim()
}
