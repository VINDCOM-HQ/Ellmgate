import { loadEvaluationsView } from "#lib/enterprise-ui/loaders/evaluations.ts"
import type { PageLoad } from "./$types"

export const load: PageLoad = async ({ data }) => ({ ...data, enterpriseView: await loadEvaluationsView("overview") })
