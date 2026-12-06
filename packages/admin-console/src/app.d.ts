declare global {
  namespace App {
    interface Error {
      message: string
      requestId?: string
      code?: string
      requirement?: import("#lib/enterprise-ui/edition-copy.ts").LicenseRequirement
      access?: import("@vindcom/platform-core/schemas/license-access").FeatureAccess
      featureLabel?: string
    }
    interface Platform {
      readonly req?: import("node:http").IncomingMessage
    }
    interface Locals {
      requestId: string
      clientAddress?: string
      tenantId?: string
      rlsBypassActive?: boolean
      rlsBypassUntil?: number
    }
  }
}

export {}
