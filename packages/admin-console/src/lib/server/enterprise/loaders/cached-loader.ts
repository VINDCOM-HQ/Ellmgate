import { bindConsoleAuditSigner } from "#lib/server/audit-signing.ts"
import { logger } from "#lib/server/server-logger.ts"
import { EnterpriseEditionRequired, errorNameOf } from "../errors.ts"

export type CachedEnterpriseLoader<T> = {
  readonly load: () => Promise<T>
  readonly peek: () => T | null
}

export function createCachedEnterpriseLoader<T>(module: string, importer: () => Promise<T>): CachedEnterpriseLoader<T> {
  let resolved: T | null = null
  let pending: Promise<T> | null = null
  let failureReported = false

  const reportFailureOnce = (error: unknown): void => {
    if (failureReported) return
    failureReported = true
    logger.warn("enterprise module load failed", { module, errorName: errorNameOf(error) })
  }

  const load = async (): Promise<T> => {
    if (resolved !== null) return resolved
    if (!pending) {
      bindConsoleAuditSigner()
      pending = importer()
        .then((value) => {
          resolved = value
          return value
        })
        .catch((error: unknown) => {
          pending = null
          reportFailureOnce(error)
          throw new EnterpriseEditionRequired({ cause: error })
        })
    }
    return pending
  }

  return { load, peek: () => resolved }
}
