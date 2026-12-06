import { error } from "@sveltejs/kit"
import { and, asc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm"
import type {
  HiveMindAuditEntry,
  HiveMindChatModelOption,
  HiveMindConsoleHost,
  HiveMindDirectoryName,
  HiveMindHostAuth,
  HiveMindHostOperator,
  HiveMindUserDirectory,
} from "@vindcom/platform-core/enterprise-contracts/hivemind-console"
import type {
  HiveMindConsoleServerHost,
  SubjectIdentityCandidate,
  SubjectIdentityLookup,
} from "@vindcom/platform-core/enterprise-contracts/hivemind-console-server"
import type { AccessDirectoryEntry } from "@vindcom/platform-core/enterprise-contracts/hivemind-knowledge"
import { isAgentChatModelType, resolveModelType } from "@vindcom/platform-core/schemas/llm-config"
import { db } from "#db"
import { llmConfigTable, userTable } from "#schema"
import { ApiError } from "#lib/server/api-utils.ts"
import { licenseFeatureRequired } from "@vindcom/platform-core/http/license-refusal"
import { auditLog } from "#lib/server/audit.ts"
import { auditDiff, auditSnapshot } from "#lib/server/audit-details.ts"
import { requireAuth, requireRole, type AuthContext } from "#lib/server/auth.ts"
import { resolveUserId } from "#lib/server/chat-utils.ts"
import { getEffectiveLicenseContext, hasLicenseFeature } from "#lib/server/license-features.ts"
import { WIKI_FEATURE } from "#lib/server/wiki-entitlement.ts"
import { IdentityProviderStore } from "#lib/server/identity-provider-store.ts"
import { subjectMatcher } from "#lib/server/subject-matcher.ts"
import { configuredIdpSubjectSpace, CONSOLE_SUBJECT_SPACE } from "#lib/server/subject-space.ts"
import { loadHiveMindConsoleServer } from "../loaders/hivemind-console-server.ts"
import { directoryEntry } from "./hivemind-directory-entry.ts"

const MAX_DIRECTORY_PAGE = 100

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
): Promise<AccessDirectoryEntry[]> {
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

async function getUser(tenantId: string, userId: string): Promise<AccessDirectoryEntry | null> {
  const rows = await db()
    .select(DIRECTORY_COLUMNS)
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), eq(userTable.id, userId)))
    .limit(1)
  return rows[0] ? directoryEntry(rows[0]) : null
}

async function getUserNames(tenantId: string, userIds: readonly string[]): Promise<HiveMindDirectoryName[]> {
  if (userIds.length === 0) return []
  return db()
    .select({ id: userTable.id, displayName: userTable.displayName, email: userTable.email })
    .from(userTable)
    .where(and(eq(userTable.tenantId, tenantId), inArray(userTable.id, [...userIds])))
}

async function listChatModels(tenantId: string): Promise<HiveMindChatModelOption[]> {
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

async function candidatesMatching(lookup: SubjectIdentityLookup, matcher: SQL): Promise<SubjectIdentityCandidate[]> {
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

async function findSubjectCandidates(lookup: SubjectIdentityLookup): Promise<SubjectIdentityCandidate[]> {
  const directory = lookup.matchDirectoryId ? subjectMatcher(lookup.externalSubjectId, CONSOLE_SUBJECT_SPACE) : null
  const byDirectoryId = directory ? await candidatesMatching(lookup, directory) : []
  if (byDirectoryId.length > 0) return byDirectoryId
  const idp = subjectMatcher(lookup.externalSubjectId, configuredIdpSubjectSpace(IdentityProviderStore.ssoEnv))
  return idp ? candidatesMatching(lookup, idp) : []
}

async function hasHiveMindEntitlement(tenantId: string): Promise<boolean> {
  return hasLicenseFeature(await getEffectiveLicenseContext(tenantId), WIKI_FEATURE)
}

export function createHiveMindConsoleServerHost(): HiveMindConsoleServerHost<AuthContext> {
  return {
    requireRole,
    hasHiveMindEntitlement,
    findSubjectCandidates,
    reject: (status, message, code) => {
      throw new ApiError(status, message, code)
    },
    licenseRequired: (message) => {
      throw licenseFeatureRequired(message, WIKI_FEATURE)
    },
  }
}

function isDevelopment(): boolean {
  return import.meta.env.DEV || process.env.NODE_ENV === "development"
}

export function createHiveMindConsoleHost(): HiveMindConsoleHost {
  const contexts = new WeakMap<HiveMindHostAuth, AuthContext>()

  const remember = (auth: AuthContext): HiveMindHostAuth => {
    const handle: HiveMindHostAuth = {
      tenantId: auth.tenantId,
      userId: auth.userId,
      email: auth.email,
      sessionId: auth.session?.id,
    }
    contexts.set(handle, auth)
    return handle
  }

  const recall = (handle: HiveMindHostAuth): AuthContext => {
    const auth = contexts.get(handle)
    if (!auth) throw new ApiError(401, "Authentication failed")
    return auth
  }

  const users: HiveMindUserDirectory = { search: searchUsers, get: getUser, getMany: getUserNames }

  return {
    requireAuth: async (request) => remember(await requireAuth(request)),
    requireRole: async (request, role) => remember(await requireRole(request, role)),
    requireOperator: async (request): Promise<HiveMindHostOperator> => {
      const operator = await (await loadHiveMindConsoleServer()).requireOperator(request)
      return {
        tenantId: operator.tenantId,
        actorId: operator.actorId,
        email: operator.email,
        auth: remember(operator.auth),
      }
    },
    resolveUserId: (handle) => resolveUserId(recall(handle)),
    auditLog: (handle, request, status, entry?: HiveMindAuditEntry) => auditLog(recall(handle), request, status, entry),
    auditDiff: (before, after, keys) => auditDiff(before, after, keys),
    auditSnapshot: (source, keys) => auditSnapshot(source, keys),
    users,
    listChatModels,
    isDevelopment,
    httpError: (status, message) => error(status, message),
  }
}
