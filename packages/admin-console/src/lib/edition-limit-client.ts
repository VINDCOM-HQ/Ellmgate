import type { ConsoleFetch } from "#lib/console-fetch.ts"
import { EditionLimitUsage, type LimitedResource } from "#lib/edition-limits.ts"

export async function loadEditionLimit(
  fetcher: ConsoleFetch,
  resource: LimitedResource,
): Promise<EditionLimitUsage | null> {
  try {
    const response = await fetcher(`/api/v1/edition-limits?resource=${resource}`)
    if (!response.ok) return null
    const body: unknown = await response.json()
    const parsed = EditionLimitUsage.safeParse(
      typeof body === "object" && body !== null && "data" in body ? body.data : null,
    )
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function pausedSet(usage: EditionLimitUsage | null): ReadonlySet<string> {
  return new Set(usage?.pausedIds ?? [])
}
