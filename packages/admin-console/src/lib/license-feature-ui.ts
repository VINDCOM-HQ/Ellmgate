import type { FeatureAccess } from "@vindcom/platform-core/schemas/license-access"
import { z } from "zod"

const FeatureAccessValue = z.enum(["available", "needs_community", "needs_enterprise", "unavailable"])

export function toFeatureAccess(value: unknown, fallback: FeatureAccess): FeatureAccess {
  const parsed = FeatureAccessValue.safeParse(value)
  return parsed.success ? parsed.data : fallback
}

export function isFeatureLicensed(access: FeatureAccess): boolean {
  return access === "available"
}

export function licenseActivationHref(access: FeatureAccess): string {
  if (access === "unavailable") {
    return "/license"
  }
  return "/license#license-activation"
}

export function licenseActivationCtaLabel(access: FeatureAccess): string {
  if (access === "needs_community") {
    return "Activate Community"
  }
  if (access === "needs_enterprise") {
    return "Activate Enterprise"
  }
  if (access === "unavailable") {
    return "Review license"
  }
  return "Activate license"
}
