import type { ServerHealth } from "@/utils/server-health"

export function withActiveFirst(active: string | undefined, known: readonly string[]) {
  if (!active) return [...known]
  return [active, ...known.filter((url) => url !== active)]
}

const healthRank = (health: ServerHealth | undefined) => {
  if (health?.healthy === true) return 0
  if (health?.healthy === false) return 2
  return 1
}

export function rankServers(
  urls: readonly string[],
  active: string | undefined,
  health: Readonly<Record<string, ServerHealth | undefined>>,
) {
  const position = new Map(urls.map((url, index) => [url, index]))
  const weight = (url: string) => (url === active ? -1 : healthRank(health[url]))
  return urls.toSorted(
    (left, right) => weight(left) - weight(right) || (position.get(left) ?? 0) - (position.get(right) ?? 0),
  )
}

export function isOverallHealthy(input: { desktop: boolean; mcpIssue: boolean; serverHealthy: boolean | undefined }) {
  if (input.mcpIssue) return false
  if (input.desktop) return true
  return input.serverHealthy === true
}

export const countPrefix = (count: number) => (count > 0 ? `${count} ` : "")
