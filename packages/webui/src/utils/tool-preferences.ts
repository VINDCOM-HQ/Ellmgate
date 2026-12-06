export const COMMUNITY_TOOL_PREFERENCE_KEYS: readonly string[] = ["web_search"]

export function mergeToolPreferences(
  community: Readonly<Record<string, boolean>>,
  extension: Readonly<Record<string, boolean>>,
): Record<string, boolean> {
  const admitted = Object.entries(extension).filter(
    ([key]) => !COMMUNITY_TOOL_PREFERENCE_KEYS.includes(key) && !Object.hasOwn(community, key),
  )
  return { ...Object.fromEntries(admitted), ...community }
}
