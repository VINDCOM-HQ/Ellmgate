import { loadWikiPage, runWikiAction } from "#lib/server/wiki-route.ts"
import type { Actions, PageServerLoad } from "./$types"

export const load: PageServerLoad = (event) =>
  loadWikiPage(event, (hiveMind, pageEvent) => hiveMind.wiki.sourceCandidate.load(pageEvent))

export const actions: Actions = {
  trust: (event) => runWikiAction(event, (hiveMind) => hiveMind.wiki.sourceCandidate.trust),
  propose: (event) => runWikiAction(event, (hiveMind) => hiveMind.wiki.sourceCandidate.propose),
  promote: (event) => runWikiAction(event, (hiveMind) => hiveMind.wiki.sourceCandidate.promote),
}
