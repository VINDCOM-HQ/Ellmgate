import { loadWikiPage, runWikiAction } from "#lib/server/wiki-route.ts"
import type { Actions, PageServerLoad } from "./$types"

export const load: PageServerLoad = (event) =>
  loadWikiPage(event, (hiveMind, pageEvent) => hiveMind.wiki.operations.load(pageEvent))

export const actions: Actions = {
  setMode: (event) => runWikiAction(event, (hiveMind) => hiveMind.wiki.operations.actions.setMode),
  setParticipation: (event) =>
    runWikiAction(event, (hiveMind) => hiveMind.wiki.operations.actions.setParticipation),
  setGraph: (event) => runWikiAction(event, (hiveMind) => hiveMind.wiki.operations.actions.setGraph),
}
