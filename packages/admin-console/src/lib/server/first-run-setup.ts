import { ne, or } from "drizzle-orm"
import { db } from "#db"
import { identityProviderTable, tenantTable, userTable } from "#schema"
import { logger } from "#lib/server/server-logger.ts"
import { env } from "#runtime-env"
import { FirstRunSetupCode } from "#lib/server/first-run-setup-code.ts"

export const FIRST_RUN_SETUP_UNAVAILABLE = "Setup is not available."

const LOCAL_DIRECTORY = "local"

async function anyUser(): Promise<boolean> {
  const rows = await db().select({ id: userTable.id }).from(userTable).limit(1)
  return rows.length > 0
}

async function anyIdentityProvider(): Promise<boolean> {
  const rows = await db().select({ singleton: identityProviderTable.singleton }).from(identityProviderTable).limit(1)
  return rows.length > 0
}

async function anyDirectoryTenant(): Promise<boolean> {
  const rows = await db()
    .select({ id: tenantTable.id })
    .from(tenantTable)
    .where(or(ne(tenantTable.idpDirectoryId, LOCAL_DIRECTORY), ne(tenantTable.idpType, LOCAL_DIRECTORY)))
    .limit(1)
  return rows.length > 0
}

export async function firstRunSetupOpen(): Promise<boolean> {
  try {
    const markers = await Promise.all([anyUser(), anyIdentityProvider(), anyDirectoryTenant()])
    return markers.every((present) => !present)
  } catch (error) {
    logger.error("first-run setup eligibility check failed; setup stays closed", { error })
    return false
  }
}

export async function setupCompletedFor(authenticated: boolean): Promise<boolean> {
  if (authenticated) return true
  return !(await firstRunSetupOpen())
}

export async function prepareFirstRunSetupCode(): Promise<void> {
  await FirstRunSetupCode.prepareAtBoot({
    setupOpen: firstRunSetupOpen,
    presetToken: () => env().ADMIN_SETUP_TOKEN,
    log: (line) => logger.info(line),
  })
}
