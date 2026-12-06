import { guardPageLoad } from "#lib/server/page-auth.ts"
import type { PageServerLoad } from "./$types"
import { requireAuth } from "#lib/server/auth.ts"
import { License } from "@vindcom/platform-core/schemas/license"
import {
  ELLMGATE_COMMUNITY_BASELINE,
  ELLMGATE_PRICING_EDITIONS,
  ELLMGATE_PRICING_FAQ,
  ELLMGATE_PRICING_FOOTNOTE,
  ELLMGATE_PRICING_TAGLINE,
} from "@vindcom/platform-core/pricing/ellmgate-pricing"

export const load: PageServerLoad = async ({ request, url }) => {
  await guardPageLoad(url, () => requireAuth(request))

  return {
    pricing: {
      tagline: ELLMGATE_PRICING_TAGLINE,
      footnote: ELLMGATE_PRICING_FOOTNOTE,
      editions: ELLMGATE_PRICING_EDITIONS,
      faq: ELLMGATE_PRICING_FAQ,
      communityBaseline: ELLMGATE_COMMUNITY_BASELINE,
      featureCatalog: License.FEATURE_CATALOG,
    },
  }
}
