import { loadShadowAiView } from "#lib/enterprise-ui/loaders/shadow-ai.ts"
import type { PageLoad } from "./$types"

export const load: PageLoad = async ({ data }) => ({ ...data, enterpriseView: await loadShadowAiView("discovery") })
