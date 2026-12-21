const TRAILING_SEPARATORS = /[\\/]+$/

export const workspaceKey = (directory: string) => directory.replace(TRAILING_SEPARATORS, "")

export function projectPathKey(directory: string) {
  const path = workspaceKey(directory)
  if (/^[a-z]:[\\/]/i.test(directory)) return path[0].toUpperCase() + path.slice(1).replaceAll("\\", "/")
  if (directory.startsWith("\\\\")) return path.replaceAll("\\", "/")
  return path
}
