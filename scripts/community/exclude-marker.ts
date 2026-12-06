export const COMMUNITY_EXCLUDE_MARKER = ".community-exclude"

function normalize(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\.\//, "")
}

export function markedDirectories(tracked: readonly string[]): string[] {
  return tracked
    .map(normalize)
    .filter((path) => path === COMMUNITY_EXCLUDE_MARKER || path.endsWith(`/${COMMUNITY_EXCLUDE_MARKER}`))
    .map((path) => path.slice(0, Math.max(0, path.length - COMMUNITY_EXCLUDE_MARKER.length - 1)))
}

export function isUnderMarkedDirectory(path: string, marked: readonly string[]): boolean {
  const normalized = normalize(path)
  return marked.some((dir) => dir === "" || normalized === dir || normalized.startsWith(`${dir}/`))
}
