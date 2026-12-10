import z from "zod"
import { parseInput } from "#lib/server/api-utils.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { logger } from "#lib/server/server-logger.ts"

export const ELEVATED_EXECUTION_CHANGE_SOURCE = "elevated_execution"
export const NO_STORE: Readonly<Record<string, string>> = { "Cache-Control": "no-store" }
export const ENTRY_NOT_FOUND = "Elevated execution entry not found"

const EntryId = z.string().uuid()

export function entryIdOf(id: string | undefined): string {
  return parseInput(EntryId, id).toLowerCase()
}

export function publishElevatedExecutionChange(tenantId: string): void {
  void Promise.resolve(ConfigPublisher.publishConfigChanged(tenantId, ELEVATED_EXECUTION_CHANGE_SOURCE)).catch(
    (error: unknown) =>
      logger.error("elevated execution config publish failed", {
        error: error instanceof Error ? error.name : typeof error,
      }),
  )
}
