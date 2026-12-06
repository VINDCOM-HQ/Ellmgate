import { loadObservabilityView } from "#lib/enterprise-ui/loaders/observability.ts"
import type { PageLoad } from "./$types"

export const load: PageLoad = async ({ data }) => ({ ...data, enterpriseView: await loadObservabilityView("sessions") })
