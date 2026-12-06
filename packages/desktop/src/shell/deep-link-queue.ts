export const DEEP_LINK_EVENT = "ellmgate:deep-link"

type Bridge = { deepLinks?: string[] }
export type DeepLinkHost = { __ELLMGATE__?: Bridge }

export function enqueueDeepLinks<T extends DeepLinkHost>(host: T, urls: readonly string[]): void {
  const bridge = host.__ELLMGATE__ ?? {}
  host.__ELLMGATE__ = { ...bridge, deepLinks: [...(bridge.deepLinks ?? []), ...urls] }
}
