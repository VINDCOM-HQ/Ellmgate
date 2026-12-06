import { error } from "@sveltejs/kit"
import { featureAccessMessage, type FeatureAccess } from "@vindcom/platform-core/schemas/license-access"
import { LICENSE_REQUIRED_CODE, LicenseRequirement } from "#lib/enterprise-ui/edition-copy.ts"
import { licenceAccessFromMessage } from "#lib/enterprise-ui/error-view.ts"
import { ApiError } from "#lib/server/api-utils.ts"
import { isEnterpriseEditionRequired } from "#lib/server/enterprise/errors.ts"

const LICENCE_FORBIDDEN_STATUS = 403

type LockedFeatureAccess = Exclude<FeatureAccess, "available">

function isClientStatus(status: number): boolean {
  return status >= 400 && status <= 499
}

function labelled(featureLabel: string | undefined): { featureLabel?: string } {
  return featureLabel === undefined ? {} : { featureLabel }
}

function lockedAccessOf(access: FeatureAccess): LockedFeatureAccess {
  return access === "available" ? "needs_enterprise" : access
}

function lockedAccessMessage(access: LockedFeatureAccess): string {
  return featureAccessMessage(access) ?? ""
}

export function refuseEnterpriseFeature(access: FeatureAccess, featureLabel?: string): never {
  const locked = lockedAccessOf(access)
  error(LICENCE_FORBIDDEN_STATUS, lockedAccessMessage(locked), {
    code: LICENSE_REQUIRED_CODE,
    requirement: LicenseRequirement.feature,
    access: locked,
    ...labelled(featureLabel),
  })
}

export function rethrowAsEnterprisePageError(cause: unknown, featureLabel?: string): never {
  if (isEnterpriseEditionRequired(cause)) {
    error(LICENCE_FORBIDDEN_STATUS, cause.message, {
      code: LICENSE_REQUIRED_CODE,
      requirement: LicenseRequirement.edition,
      ...labelled(featureLabel),
    })
  }
  if (cause instanceof ApiError && isClientStatus(cause.status)) {
    const access = cause.status === LICENCE_FORBIDDEN_STATUS ? licenceAccessFromMessage(cause.message) : null
    if (access !== null) refuseEnterpriseFeature(access, featureLabel)
    error(cause.status, cause.message, cause.code === undefined ? {} : { code: cause.code })
  }
  throw cause
}
