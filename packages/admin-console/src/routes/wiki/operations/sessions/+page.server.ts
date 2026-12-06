import { normaliseSessionLookupKey } from "#lib/session-lookup.ts"
import { loadWikiPage } from "#lib/server/wiki-route.ts"
import type { PageServerLoad } from "./$types"

export const load: PageServerLoad = (event) =>
  loadWikiPage(event, async (hiveMind, pageEvent) => {
    const { courierConfigured } = await pageEvent.parent()
    const requested = normaliseSessionLookupKey(event.url.searchParams.get("sessionKey"))
    if (!requested.ok) {
      return {
        sessionKey: requested.raw,
        invalidReason: requested.reason,
        rollup: null,
        searched: requested.raw !== "",
        courierConfigured,
      }
    }
    if (requested.value === null) {
      return { sessionKey: "", invalidReason: null, rollup: null, searched: false, courierConfigured }
    }
    const rollup = await hiveMind.wiki.sessions.loadRollup(pageEvent, requested.value)
    return { sessionKey: requested.value, invalidReason: null, rollup, searched: true, courierConfigured }
  })
