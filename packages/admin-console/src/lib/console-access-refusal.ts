import { ConsoleApiError } from "#lib/console-fetch.ts"

export namespace ConsoleAccessRefusal {
  export const CODE = "console_access_denied"
  export const PAGE = "/login/app-account"

  export function matches(error: unknown): boolean {
    return error instanceof ConsoleApiError && error.status === 403 && error.code === CODE
  }
}
