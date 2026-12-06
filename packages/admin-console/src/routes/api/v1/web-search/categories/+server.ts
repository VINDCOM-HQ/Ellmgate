import { CATEGORIES } from "@ellmgate-ai/web-categories"
import { requireAuth } from "#lib/server/auth.ts"
import { handleError } from "#lib/server/api-utils.ts"
import { withNoStore } from "#lib/server/gateway-tenant-directory.ts"
import { loadWebCategoryBundle } from "#lib/server/web-category-bundle.ts"
import { logger } from "#lib/server/server-logger.ts"
import type { RequestHandler } from "./$types"

const NO_STORE = { "Cache-Control": "no-store" }

async function packInfo() {
  try {
    const { bundled } = await loadWebCategoryBundle()
    const { version, sha256, entryCount, createdAt } = bundled.manifest
    return { version, sha256, entryCount, createdAt }
  } catch (error) {
    logger.error("web category pack unavailable", { error: error })
    return null
  }
}

export const GET: RequestHandler = async ({ request }) => {
  try {
    await requireAuth(request)
    return Response.json({ data: { categories: CATEGORIES, pack: await packInfo() } }, { headers: NO_STORE })
  } catch (e) {
    return withNoStore(handleError(e))
  }
}
