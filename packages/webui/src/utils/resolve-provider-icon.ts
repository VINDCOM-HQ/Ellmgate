import { iconNames, type IconName } from "@ellmgate-ai/ui/icons/provider"

const PROVIDER_ICON_IDS = new Set<string>(iconNames)

export function resolveProviderIconId(providerId: string | undefined | null): IconName | null {
  const trimmed = providerId?.trim()
  if (!trimmed) return null
  if (!PROVIDER_ICON_IDS.has(trimmed)) return null
  return trimmed as IconName
}
