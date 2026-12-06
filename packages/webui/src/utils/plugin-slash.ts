export type PluginToolCommand = {
  name: string
  description?: string | null
  pluginName: string
}

export type PluginSlashExpansion = {
  text: string
  pluginName: string
}

export function pluginToolNudge(toolKey: string, args: string): string {
  const base = [
    "Use the `" + toolKey + "` tool to handle the following request.",
    "Infer the tool's arguments from the request. If a required argument is missing and cannot be inferred, ask before calling the tool.",
  ].join("\n")
  const trimmed = args.trim()
  return trimmed.length > 0 ? base + "\n\nRequest: " + trimmed : base
}

export function expandPluginSlash(input: string, tools: readonly PluginToolCommand[]): PluginSlashExpansion | null {
  const trimmed = input.trimStart()
  if (!trimmed.startsWith("/")) return null

  const afterSlash = trimmed.slice(1)
  const match = /^([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/.exec(afterSlash)
  if (!match) return null

  const name = match[1]!
  const args = match[2] ?? ""

  const tool = tools.find((t) => t.name === name)
  if (!tool) return null

  return { text: pluginToolNudge(tool.name, args), pluginName: tool.pluginName }
}
