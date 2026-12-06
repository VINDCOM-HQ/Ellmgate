import { loadWikiPage, runWikiAction } from "#lib/server/wiki-route.ts"
import type { Actions, PageServerLoad } from "./$types"

export const load: PageServerLoad = (event) =>
  loadWikiPage(event, (hiveMind, pageEvent) => hiveMind.wiki.review.load(pageEvent))

export const actions: Actions = {
  decide: (event) => runWikiAction(event, (hiveMind) => hiveMind.wiki.review.decide),
  resolveDispute: (event) => runWikiAction(event, (hiveMind) => hiveMind.wiki.review.resolveDispute),
}
