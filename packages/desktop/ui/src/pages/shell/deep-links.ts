export const deepLinkEvent = "ellmgate:deep-link"

const SCHEME = "ellmgate:"
const OPEN_PROJECT = "open-project"

export function parseDeepLink(input: string): string | undefined {
  if (!input.startsWith(`${SCHEME}//`)) return undefined
  const link = new URL(input)
  if (link.hostname !== OPEN_PROJECT) return undefined
  return link.searchParams.get("directory") || undefined
}

export const collectOpenProjectDeepLinks = (urls: string[]) =>
  urls.flatMap((url) => {
    const directory = parseDeepLink(url)
    return directory ? [directory] : []
  })

type DeepLinkHost = Window & { __ELLMGATE__?: { deepLinks?: string[] } }

export function drainPendingDeepLinks(target: DeepLinkHost): string[] {
  const bridge = target.__ELLMGATE__
  const queued = bridge?.deepLinks ?? []
  if (queued.length === 0) return []
  if (bridge) bridge.deepLinks = []
  return queued
}
