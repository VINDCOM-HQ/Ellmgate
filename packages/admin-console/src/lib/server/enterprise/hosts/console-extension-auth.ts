import type { ConsoleExtensionAuth } from "@vindcom/platform-core/enterprise-contracts/console-extensions"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import type { AuthContext } from "#lib/server/auth.ts"

export type ConsoleExtensionAuthRegistry = {
  readonly remember: (auth: AuthContext) => ConsoleExtensionAuth
  readonly recall: (handle: ConsoleExtensionAuth) => AuthContext
}

export function createConsoleExtensionAuthRegistry(): ConsoleExtensionAuthRegistry {
  const contexts = new WeakMap<ConsoleExtensionAuth, AuthContext>()
  return {
    remember: (auth) => {
      const handle: ConsoleExtensionAuth = {
        tenantId: auth.tenantId,
        userId: auth.userId,
        email: auth.email,
        sessionId: auth.session?.id,
      }
      contexts.set(handle, auth)
      return handle
    },
    recall: (handle) => {
      const auth = contexts.get(handle)
      if (!auth) throw new ApiError(401, "Authentication failed")
      return auth
    },
  }
}

export const consoleExtensionAuth: ConsoleExtensionAuthRegistry = createConsoleExtensionAuthRegistry()
