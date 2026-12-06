export function sanitizeToolIdentifier(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, "_")
}

export function toolWireName(pluginName: string, toolName: string): string {
  return sanitizeToolIdentifier(pluginName) + "_" + sanitizeToolIdentifier(toolName)
}
