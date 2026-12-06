import type { EnterpriseWebuiOidcModule } from "@vindcom/platform-core/enterprise-contracts/webui-oidc"
import type { WebuiEnterpriseExtension } from "@vindcom/platform-core/enterprise-contracts/webui-extension"

export class EnterpriseEditionRequired extends Error {
  constructor() {
    super("This feature requires the Enterprise edition of Ellmgate.")
    this.name = "EnterpriseEditionRequired"
  }
}

let cached: EnterpriseWebuiOidcModule | null = null
let loading: Promise<EnterpriseWebuiOidcModule> | null = null

async function importWebuiOidc(): Promise<EnterpriseWebuiOidcModule> {
  const mod = await import("@vindcom/enterprise-core-ee/auth/webui-oidc")
  return { buildAuthUrl: mod.buildAuthUrl, exchangeCode: mod.exchangeCode, refreshTokens: mod.refreshTokens }
}

export async function loadEnterpriseWebuiOidc(): Promise<EnterpriseWebuiOidcModule> {
  if (cached) return cached
  if (!loading) {
    loading = importWebuiOidc()
      .then((mod) => {
        cached = mod
        return mod
      })
      .catch(() => {
        loading = null
        throw new EnterpriseEditionRequired()
      })
  }
  return loading
}

export type WebuiExtensionImporter = () => Promise<WebuiEnterpriseExtension>

export type WebuiExtensionLoader = () => Promise<WebuiEnterpriseExtension | null>

export function createWebuiExtensionLoader(importer: WebuiExtensionImporter): WebuiExtensionLoader {
  let loaded: WebuiEnterpriseExtension | null = null
  let pending: Promise<WebuiEnterpriseExtension | null> | null = null

  return () => {
    if (loaded) return Promise.resolve(loaded)
    if (!pending) {
      pending = importer()
        .then((extension) => {
          loaded = extension
          return extension
        })
        .catch(() => {
          pending = null
          return null
        })
    }
    return pending
  }
}

async function importWebuiExtension(): Promise<WebuiEnterpriseExtension> {
  const mod = await import("@vindcom/webui-enterprise")
  return mod.webuiEnterpriseExtension
}

export const loadWebuiEnterpriseExtension: WebuiExtensionLoader = createWebuiExtensionLoader(importWebuiExtension)
