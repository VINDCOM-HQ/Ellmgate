import { loadWikiPage } from "#lib/server/wiki-route.ts"
import type { PageServerLoad } from "./$types"

export const load: PageServerLoad = (event) =>
  loadWikiPage(event, (hiveMind, pageEvent) => hiveMind.wiki.sourceCompiler.load(pageEvent))
