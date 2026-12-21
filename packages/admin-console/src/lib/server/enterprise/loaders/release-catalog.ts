import { isEnterpriseModuleAbsent } from "@ellmgate-ai/util/enterprise-module-absence"
import { isEnterpriseEditionRequired } from "../errors"
import { createCachedEnterpriseLoader } from "./cached-loader"

const specifier = "@vindcom/admin-console-enterprise/release-catalog"
const loader = createCachedEnterpriseLoader("release-catalog", async () => {
  const module = await import("@vindcom/admin-console-enterprise/release-catalog")
  return module.enterpriseReleaseCatalog
})

export async function loadOptionalEnterpriseReleaseCatalog() {
  try {
    return await loader.load()
  } catch (error) {
    if (isEnterpriseEditionRequired(error) && isEnterpriseModuleAbsent(error.cause, specifier)) return null
    throw error
  }
}
