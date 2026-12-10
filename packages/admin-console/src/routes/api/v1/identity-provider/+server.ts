import { eq } from "drizzle-orm"
import { Encryption } from "@vindcom/platform-core/security/encryption"
import { requireRole } from "#lib/server/auth.ts"
import { recordConsoleChange } from "#lib/server/console-change.ts"
import { parseBody, handleError } from "#lib/server/api-utils.ts"
import { IdentityProviderStore } from "#lib/server/identity-provider-store.ts"
import { requireIdentityProviderLicence } from "#lib/server/identity-provider-licence.ts"
import { ConfigPublisher } from "#lib/server/config-publisher.ts"
import { IdentityProviderInput } from "#lib/server/identity-provider-schema.ts"
import { db } from "#db"
import { identityProviderTable } from "#schema"
import { env } from "#runtime-env"
import { loadUserKeyPolicy } from "#lib/server/enrollment/user-key-policy.ts"
import { resolveAdminActor } from "#lib/server/enrollment/admin-actor.ts"
import { trustedClientAddress } from "#lib/server/enrollment/rate-limits.ts"
import { requireOwnerStepUp } from "#lib/server/enrollment/owner-step-up.ts"
import { CHANGE_WEBUI_CLIENT_WORDING } from "#lib/server/enrollment/step-up.ts"
import type { RequestHandler } from "./$types"

function nullify(value: string | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

async function encryptedSecret(value: string): Promise<string | null> {
  return value ? await Encryption.encrypt(value, env().ENCRYPTION_KEY) : null
}

async function nextWebuiClientSecret(
  existing: { webuiClientId: string | null; webuiClientSecretEnc: string | null } | null,
  webuiClientId: string | null,
  submitted: string | undefined,
): Promise<string | null> {
  if (!webuiClientId) return null
  if (submitted !== undefined) return encryptedSecret(submitted)
  return existing?.webuiClientId === webuiClientId ? (existing.webuiClientSecretEnc ?? null) : null
}

async function currentRow() {
  const [row] = await db()
    .select()
    .from(identityProviderTable)
    .where(eq(identityProviderTable.singleton, true))
    .limit(1)
  return row ?? null
}

function maskedView(row: Awaited<ReturnType<typeof currentRow>>) {
  if (!row) return null
  return {
    provider: row.provider,
    adminClientId: row.adminClientId,
    hasAdminClientSecret: Boolean(row.adminClientSecretEnc),
    agentClientIds: row.agentClientIds ?? [],
    webuiClientId: row.webuiClientId ?? null,
    hasWebuiClientSecret: Boolean(row.webuiClientSecretEnc),
    additionalAudiences: row.additionalAudiences ?? [],
    tenantDirectoryId: row.tenantDirectoryId,
    domain: row.domain,
    discoveryUrl: row.discoveryUrl,
    scopes: row.scopes,
    claimUserId: row.claimUserId,
    claimEmail: row.claimEmail,
    claimGroups: row.claimGroups,
    enabled: row.enabled,
  }
}

export const GET: RequestHandler = async ({ request }) => {
  try {
    await requireRole(request, ["manage_platform", "view_configuration"])
    await requireIdentityProviderLicence()
    return Response.json({ data: maskedView(await currentRow()) })
  } catch (e) {
    return handleError(e)
  }
}

export const PATCH: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_platform")
    await requireIdentityProviderLicence()
    const body = await parseBody(request, IdentityProviderInput)

    const existing = await currentRow()
    const webuiClientIdBefore = existing?.webuiClientId ?? null
    const webuiClientIdAfter = body.webuiClientId ?? null
    if (
      webuiClientIdBefore !== webuiClientIdAfter &&
      (await loadUserKeyPolicy(auth.tenantId)).requireEnrolledDeviceMode === "enforce"
    ) {
      await requireOwnerStepUp(
        auth,
        await resolveAdminActor(auth),
        body.password,
        trustedClientAddress(request),
        CHANGE_WEBUI_CLIENT_WORDING,
      )
    }
    const adminClientSecretEnc =
      body.adminClientSecret === undefined
        ? (existing?.adminClientSecretEnc ?? null)
        : await encryptedSecret(body.adminClientSecret)
    const webuiClientSecretEnc = await nextWebuiClientSecret(existing, webuiClientIdAfter, body.webuiClientSecret)

    const values = {
      singleton: true,
      provider: body.provider,
      adminClientId: body.adminClientId,
      adminClientSecretEnc,
      agentClientIds: body.agentClientIds,
      webuiClientId: webuiClientIdAfter,
      webuiClientSecretEnc,
      additionalAudiences: body.additionalAudiences,
      tenantDirectoryId: nullify(body.tenantDirectoryId),
      domain: nullify(body.domain),
      discoveryUrl: nullify(body.discoveryUrl),
      scopes: nullify(body.scopes),
      claimUserId: nullify(body.claimUserId),
      claimEmail: nullify(body.claimEmail),
      claimGroups: nullify(body.claimGroups),
      enabled: body.enabled,
      updatedAt: new Date(),
    }

    await db()
      .insert(identityProviderTable)
      .values(values)
      .onConflictDoUpdate({ target: identityProviderTable.singleton, set: values })

    await IdentityProviderStore.refresh()
    await ConfigPublisher.publishIdentityProviderChanged()
    const stored = await currentRow()
    await recordConsoleChange(auth, request, 200, { resourceKey: "singleton", before: existing, after: stored })
    if (webuiClientIdBefore !== values.webuiClientId) {
      await recordConsoleChange(auth, request, 200, {
        action: "identity_provider_webui_client_change",
        resource: "identity_provider",
        resourceKey: "singleton",
        before: { webuiClientId: webuiClientIdBefore },
        after: { webuiClientId: values.webuiClientId },
      })
    }

    return Response.json({ data: maskedView(stored) })
  } catch (e) {
    return handleError(e)
  }
}

export const DELETE: RequestHandler = async ({ request }) => {
  try {
    const auth = await requireRole(request, "manage_platform")
    const existing = await currentRow()
    await db().delete(identityProviderTable).where(eq(identityProviderTable.singleton, true))
    await IdentityProviderStore.refresh()
    await ConfigPublisher.publishIdentityProviderChanged()
    await recordConsoleChange(auth, request, 204, { resourceKey: "singleton", before: existing, after: null })
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } })
  } catch (e) {
    return handleError(e)
  }
}
