export const ACCOUNT_SUSPENDED_CODE = "account_suspended"
export const ACCOUNT_SUSPENDED_MESSAGE = "Your account has been suspended by your organisation."

export function isAccountSuspendedCode(code: unknown): boolean {
  return code === ACCOUNT_SUSPENDED_CODE
}

export class AccountSuspendedError extends Error {
  constructor() {
    super(ACCOUNT_SUSPENDED_MESSAGE)
    this.name = "AccountSuspendedError"
  }
}
