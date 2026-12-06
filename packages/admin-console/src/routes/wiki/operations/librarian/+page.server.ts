import { loadWikiPage, runWikiAction } from "#lib/server/wiki-route.ts"
import type { Actions, PageServerLoad } from "./$types"

export const load: PageServerLoad = (event) =>
  loadWikiPage(event, (hiveMind, pageEvent) => hiveMind.wiki.operations.load(pageEvent))

export const actions: Actions = {
  setLibrarian: (event) => runWikiAction(event, (hiveMind) => hiveMind.wiki.operations.actions.setLibrarian),
  testLibrarianPrompt: (event) =>
    runWikiAction(event, (hiveMind) => hiveMind.wiki.operations.actions.testLibrarianPrompt),
}
