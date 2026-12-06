import { loadWikiPage, runWikiAction } from "#lib/server/wiki-route.ts"
import type { Actions, PageServerLoad } from "./$types"

export const load: PageServerLoad = (event) =>
  loadWikiPage(event, (hiveMind, pageEvent) => hiveMind.wiki.sourceIntake.load(pageEvent))

export const actions: Actions = {
  default: (event) => runWikiAction(event, (hiveMind) => hiveMind.wiki.sourceIntake.submit),
}
