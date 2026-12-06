import { ApiError } from "@vindcom/platform-core/http/api-error"
import type { SubjectSpace } from "./subject-space"

export class DefinitiveAuthRefusal extends ApiError {
  readonly tenantId: string
  readonly subject: string
  readonly subjectSpace: SubjectSpace | undefined

  constructor(
    status: number,
    message: string,
    code: string | undefined,
    verified: { readonly tenantId: string; readonly subject: string; readonly subjectSpace: SubjectSpace | undefined },
  ) {
    super(status, message, code)
    this.name = "DefinitiveAuthRefusal"
    this.tenantId = verified.tenantId
    this.subject = verified.subject
    this.subjectSpace = verified.subjectSpace
  }
}
