import { errorMessageOf } from "@vindcom/platform-core/http/error-body"

export namespace RecoveryKeyPanelView {
  export type Status =
    | { readonly configured: false }
    | {
        readonly configured: true
        readonly kid: string
        readonly source: string
        readonly createdAt: string
        readonly updatedAt: string
        readonly rotatedFromKid: string | null
      }

  export type Action = "generate" | "rotate" | "none"

  export const FAILED_MESSAGE = "The recovery key action failed."

  export function actionFor(status: Status | null, isOwner: boolean): Action {
    if (!isOwner || status === null) return "none"
    return status.configured ? "rotate" : "generate"
  }

  export function steppedUpBody(body: Readonly<Record<string, unknown>>, password: string): Record<string, unknown> {
    return { ...body, ...(password ? { password } : {}) }
  }

  export function refusalMessage(body: unknown): string {
    return errorMessageOf(body, FAILED_MESSAGE)
  }
}
