import { loadExtensionPage, runExtensionAction } from "#lib/server/console-extension-route.ts"
import type { Actions, PageServerLoad } from "./$types"

export const load: PageServerLoad = (event) => loadExtensionPage(event)

export const actions: Actions = {
  default: (event) => runExtensionAction(event),
}
