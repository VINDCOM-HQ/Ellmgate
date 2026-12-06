import { error } from "@sveltejs/kit"
import { loadWikiPage, runWikiAction } from "#lib/server/wiki-route.ts"
import type { Actions, PageServerLoad } from "./$types"

export const load: PageServerLoad = async (event) => {
  const context = await loadWikiPage(event, (hiveMind, pageEvent) => hiveMind.wiki.operations.load(pageEvent))
  if (!context.isDevelopment) {
    throw error(404, "Not found")
  }
  return context
}

export const actions: Actions = {
  runPilotSim: (event) => runWikiAction(event, (hiveMind) => hiveMind.wiki.operations.actions.runPilotSim),
  resetPilotSim: (event) => runWikiAction(event, (hiveMind) => hiveMind.wiki.operations.actions.resetPilotSim),
}
