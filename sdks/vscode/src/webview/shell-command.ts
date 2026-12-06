export function shellCommandFrom(trimmedInput: string): string {
  if (!trimmedInput.startsWith("!")) return ""
  return trimmedInput.slice(1).trim()
}
