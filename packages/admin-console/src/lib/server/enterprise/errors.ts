import { ApiError, type ApiErrorOptions } from "@vindcom/platform-core/http/api-error"
import {
  ENTERPRISE_EDITION_MESSAGE,
  LICENSE_REQUIRED_CODE,
  LicenseRequirement,
} from "#lib/enterprise-ui/edition-copy.ts"

export { LICENSE_REQUIRED_CODE }

export const EDITION_REFUSAL: ApiErrorOptions = { details: { requirement: LicenseRequirement.edition } }

export class EnterpriseEditionRequired extends ApiError {
  constructor(options?: ErrorOptions) {
    super(403, ENTERPRISE_EDITION_MESSAGE, LICENSE_REQUIRED_CODE, { ...options, ...EDITION_REFUSAL })
    this.name = "EnterpriseEditionRequired"
  }
}

export function isEnterpriseEditionRequired(error: unknown): error is EnterpriseEditionRequired {
  return error instanceof EnterpriseEditionRequired
}

export function errorNameOf(error: unknown): string {
  return error instanceof Error ? error.name : typeof error
}
