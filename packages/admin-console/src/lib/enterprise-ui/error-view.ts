import { featureAccessMessage, type FeatureAccess } from "@vindcom/platform-core/schemas/license-access"
import { z } from "zod"
import { LICENSE_REQUIRED_CODE, LicenseRequirement } from "./edition-copy.ts"

const LOCKED_ACCESS = ["needs_community", "needs_enterprise", "unavailable"] as const

type LockedAccess = (typeof LOCKED_ACCESS)[number]

const LockedAccessSchema = z.enum(LOCKED_ACCESS)

const DEFAULT_LOCKED_ACCESS: LockedAccess = "needs_enterprise"

const LICENCE_FORBIDDEN_STATUS = 403

export const DEFAULT_ENTERPRISE_FEATURE_LABEL = "Enterprise feature"

export type EnterpriseErrorView =
  | { readonly kind: "edition"; readonly featureLabel: string }
  | { readonly kind: "licence"; readonly access: FeatureAccess; readonly featureLabel: string }

export type EnterpriseErrorInput = {
  readonly message?: unknown
  readonly code?: unknown
  readonly requirement?: unknown
  readonly access?: unknown
  readonly featureLabel?: unknown
}

const FeatureLabelSchema = z.string().trim().min(1).max(80)

function featureLabelOf(value: unknown): string {
  const parsed = FeatureLabelSchema.safeParse(value)
  return parsed.success ? parsed.data : DEFAULT_ENTERPRISE_FEATURE_LABEL
}

export function licenceAccessFromMessage(message: string): LockedAccess | null {
  return LOCKED_ACCESS.find((access) => featureAccessMessage(access) === message) ?? null
}

function lockedAccess(value: unknown): LockedAccess {
  const parsed = LockedAccessSchema.safeParse(value)
  return parsed.success ? parsed.data : DEFAULT_LOCKED_ACCESS
}

export function enterpriseErrorView(status: number, error: EnterpriseErrorInput | null): EnterpriseErrorView | null {
  if (error === null) return null
  const featureLabel = featureLabelOf(error.featureLabel)
  if (error.code === LICENSE_REQUIRED_CODE && error.requirement === LicenseRequirement.edition) {
    return { kind: "edition", featureLabel }
  }
  if (error.code === LICENSE_REQUIRED_CODE && error.requirement === LicenseRequirement.feature) {
    return { kind: "licence", access: lockedAccess(error.access), featureLabel }
  }
  if (status !== LICENCE_FORBIDDEN_STATUS || typeof error.message !== "string") return null
  const access = licenceAccessFromMessage(error.message)
  return access === null ? null : { kind: "licence", access, featureLabel }
}
