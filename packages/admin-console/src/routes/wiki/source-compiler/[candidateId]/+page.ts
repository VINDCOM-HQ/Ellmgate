import { loadWikiView } from "#lib/enterprise-ui/loaders/wiki.ts"
import type { PageLoad } from "./$types"

export const load: PageLoad = async ({ data }) => ({ ...data, enterpriseView: await loadWikiView("sourceCandidate") })
