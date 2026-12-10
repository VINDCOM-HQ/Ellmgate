import { error } from "@sveltejs/kit"
import { z } from "zod"
import { and, asc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm"
import type {
  ConsoleExtensionChatModel,
  ConsoleExtensionDirectoryName,
  ConsoleExtensionDirectoryUser,
  ConsoleExtensionSubjectCandidate,
  ConsoleExtensionSubjectLookup,
  ConsoleExtensionsHost,
} from "@vindcom/platform-core/enterprise-contracts/console-extensions"
import { licenseFeatureRequired } from "@vindcom/platform-core/http/license-refusal"
import { License } from "@vindcom/platform-core/schemas/license"
import { isAgentChatModelType, resolveModelType } from "@vindcom/platform-core/schemas/llm-config"
import { db } from "#db"
import { llmConfigTable, tenantTable, userTable } from "#schema"
import { ApiError, createdResponse, parseBody, parseInput } from "#lib/server/api-utils.ts"
import { auditLogSystemMaintenance } from "#lib/server/audit.ts"
import { requireAuth, requireRole } from "#lib/server/auth.ts"
import { presentedBearer } from "#lib/server/bearer.ts"
import { resolveUserId } from "#lib/server/chat-utils.ts"
import { ConsoleChangeFields } from "#lib/server/console-change-fields.ts"
import { recordAuditEntryChange, recordConsoleChange } from "#lib/server/console-change.ts"
import { createdOnce } from "#lib/server/created-once.ts"
import { getMergedPermissionFlags } from "#lib/server/department-auth.ts"
import { gatewayDeploymentTenantId } from "#lib/server/gateway-tenant.ts"
import { IdentityProviderStore } from "#lib/server/identity-provider-store.ts"
import { loadInternalLicenseEntitlement } from "#lib/server/internal-license-entitlement.ts"
import { getEffectiveLicenseContext, hasLicenseFeature } from "#lib/server/license-features.ts"
import { serviceCredentialRejected } from "#lib/server/principal-refusals.ts"
import { logger } from "#lib/server/server-logger.ts"
import { subjectMatcher } from "#lib/server/subject-matcher.ts"
import { configuredIdpSubjectSpace, CONSOLE_SUBJECT_SPACE } from "#lib/server/subject-space.ts"
import { consoleExtensionAuth, type ConsoleExtensionAuthRegistry } from "./console-extension-auth.ts"
import { directoryEntry } from "./console-extension-directory-entry.ts"

const MAX_DIRECTORY_PAGE = 100

const NO_STORE = "no-store"

const JsonObject = z.record(z.string(), z.unknown())

const DIRECTORY_COLUMNS = {
  userId: userTable.id,
  displayName: userTable.displayName,
  email: userTable.email,
  enabled: userTable.enabled,
  isOwner: userTable.isOwner,
  authSource: userTable.authSource,
}

function escapeLikePattern(query: string): string {
  return `%${query.replace(/[%_\\]/g, (match) => `\\${match}`)}%`
}

async function searchUsers(
  tenantId: string,
  input: { query?: string | null; limit?: number },
): Promise<ConsoleExtensionDirectoryUser[]> {
  const limit = Math.min(Math.max(1, input.limit ?? 25), MAX_DIRECTORY_PAGE)
  const query = input.query?.trim() ?? ""
  const tenantFilter = eq(userTable.tenantId, tenantId)
  const where =
    query.length > 0
      ? and(
          tenantFilter,
          or(ilike(userTable.displayName, escapeLikePattern(query)), ilike(userTable.email, escapeLikePattern(query))),
        )
      : tenantFilter
  const rows = await db()
    .select(DIRECTORY_COLUMNS)
    .from(userTable)
    .where(where)
    .orderBy(asc(sql`lower(${userTable.displayName})`))
    .limit(limit)
  return rows.map(directoryEntry)
}

async function getUser(tenantId: string, userId: string): Promise<ConsoleExtensionDirectoryUser | null> {
  const rows = await db()
    .select(DIRECTORY_COLUMNS)
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), eq(userTable.id, userId)))
    .limit(1)
  return rows[0] ? directoryEntry(rows[0]) : null
}

async function getUserNames(tenantId: string, userIds: readonly string[]): Promise<ConsoleExtensionDirectoryName[]> {
  if (userIds.length === 0) return []
  return db()
    .select({ id: userTable.id, displayName: userTable.displayName, email: userTable.email })
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), inArray(userTable.id, [...userIds])))
}

async function listChatModels(tenantId: string): Promise<ConsoleExtensionChatModel[]> {
  const rows = await db()
    .select({
      providerId: llmConfigTable.providerId,
      modelId: llmConfigTable.modelId,
      enabled: llmConfigTable.enabled,
      modelType: llmConfigTable.modelType,
    })
    .from(llmConfigTable)
    .where(eq(llmConfigTable.tenantId, tenantId))

  return rows
    .filter((row) => isAgentChatModelType(resolveModelType(row.modelType, row.modelId)))
    .map((row) => ({
      id: `${row.providerId}/${row.modelId}`,
      providerId: row.providerId,
      modelId: row.modelId,
      enabled: row.enabled,
      label: `${row.providerId} / ${row.modelId}`,
    }))
    .sort((a, b) => a.label.localeCompare(b.label))
}

async function candidatesMatching(
  lookup: ConsoleExtensionSubjectLookup,
  matcher: SQL,
): Promise<ConsoleExtensionSubjectCandidate[]> {
  return db()
    .select({
      id: userTable.id,
      idpUserId: userTable.idpUserId,
      entraObjectId: userTable.entraObjectId,
      enabled: userTable.enabled,
    })
    .from(userTable)
    .where(and(eq(userTable.tenantId, lookup.tenantId), matcher))
    .limit(lookup.limit)
}

async function findSubjectCandidates(
  lookup: ConsoleExtensionSubjectLookup,
): Promise<ConsoleExtensionSubjectCandidate[]> {
  const directory = lookup.matchDirectoryId ? subjectMatcher(lookup.externalSubjectId, CONSOLE_SUBJECT_SPACE) : null
  const byDirectoryId = directory ? await candidatesMatching(lookup, directory) : []
  if (byDirectoryId.length > 0) return byDirectoryId
  const idp = subjectMatcher(lookup.externalSubjectId, configuredIdpSubjectSpace(IdentityProviderStore.ssoEnv))
  return idp ? candidatesMatching(lookup, idp) : []
}

async function tenantIds(): Promise<readonly string[]> {
  return (await db().select({ id: tenantTable.id }).from(tenantTable)).map((tenant) => tenant.id)
}

function isDevelopment(): boolean {
  return import.meta.env.DEV || process.env.NODE_ENV === "development"
}

function internalJson(data: unknown): Response {
  return Response.json({ data }, { headers: { "Cache-Control": NO_STORE } })
}

export function createConsoleExtensionsHost(
  registry: ConsoleExtensionAuthRegistry = consoleExtensionAuth,
): ConsoleExtensionsHost {
  const { remember, recall } = registry
  return {
    logger: {
      error: (message, meta) => logger.error(message, meta),
      warn: (message, meta) => logger.warn(message, meta),
      info: (message, meta) => logger.info(message, meta),
    },
    requireAuth: async (request) => remember(await requireAuth(request)),
    requireRole: async (request, role) => remember(await requireRole(request, role)),
    permissionFlags: (handle) => getMergedPermissionFlags(recall(handle)),
    resolveUserId: (handle) => resolveUserId(recall(handle)),
    hasLicenseFeature: async (tenantId, feature) => {
      const key = License.featureFlagKeyOf(feature)
      return key !== null && hasLicenseFeature(await getEffectiveLicenseContext(tenantId), key)
    },
    licenseRequired: (message, feature) => {
      const key = License.featureFlagKeyOf(feature)
      if (key === null) throw new ApiError(403, message, "license_required")
      throw licenseFeatureRequired(message, key)
    },
    reject: (status, message, code) => {
      throw new ApiError(status, message, code)
    },
    httpError: (status, message) => error(status, message),
    isDevelopment,
    auditLog: (handle, request, status, entry) => recordAuditEntryChange(recall(handle), request, status, entry),
    auditDiff: (before, after, keys) => ConsoleChangeFields.diff(before, after, keys),
    auditSnapshot: (source, keys) => ConsoleChangeFields.pick(source, keys),
    recordChange: (handle, request, status, entry) => recordConsoleChange(recall(handle), request, status, entry),
    auditMaintenance: (entry) => auditLogSystemMaintenance(entry),
    users: { search: searchUsers, get: getUser, getMany: getUserNames },
    listChatModels,
    findSubjectCandidates,
    parseJsonObject: (request) => parseBody(request, JsonObject),
    parseInput: (schema, raw) => parseInput(schema, raw),
    createdOnce: (routeId, request, handle, input, create) =>
      createdOnce(routeId, request, recall(handle), input, create),
    createdResponse: (request, id, body, headers) => createdResponse(request, id, body, headers),
    presentedBearer,
    serviceCredentialRejected: () => {
      throw serviceCredentialRejected()
    },
    deploymentTenantId: gatewayDeploymentTenantId,
    licenceEntitlement: async (tenantId) => {
      const entitlement = await loadInternalLicenseEntitlement(tenantId)
      return {
        status: entitlement.status,
        licensed: entitlement.licensed,
        tier: entitlement.tier,
        expiresAt: entitlement.expiresAt,
        entitlementToken: entitlement.entitlementToken,
      }
    },
    internalJson,
    tenantIds,
  }
}
