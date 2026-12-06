import { redirect } from "@sveltejs/kit"
import { legacyWikiPageRedirectTarget } from "#lib/wiki-page-namespace.ts"
import type { PageServerLoad } from "./$types"

export const load: PageServerLoad = async ({ params, url }) => {
  throw redirect(308, legacyWikiPageRedirectTarget(params.page, url.search))
}
