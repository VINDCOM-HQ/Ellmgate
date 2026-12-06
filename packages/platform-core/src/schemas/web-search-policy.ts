import z from "zod"
import {
  CATEGORIES as CATEGORY_DEFINITION_LIST,
  CATEGORY_IDS,
  CategoryId,
  CategoryInput,
  hostMatches,
  normaliseCategoryIds,
  normaliseDomainPattern,
  normaliseDomainPatterns,
  parseDomainPattern,
  toAsciiHost as toAsciiPolicyHost,
  urlHostname,
  type CategoryDefinition,
  type DomainPattern as PolicyDomainPattern,
} from "@ellmgate-ai/web-categories"

export namespace WebSearchPolicy {
  export const CATEGORIES = CATEGORY_IDS
  export const CATEGORY_DEFINITIONS: readonly CategoryDefinition[] = CATEGORY_DEFINITION_LIST

  export const ENFORCEMENT_MODES = ["enforce", "observe"] as const
  export const Enforcement = z.enum(ENFORCEMENT_MODES)
  export type Enforcement = z.infer<typeof Enforcement>

  export const DomainList = z.array(z.string().max(2048)).overwrite((domains) => normalizeDomainList(domains))

  export const Category = CategoryId
  export type Category = CategoryId

  export const CategoryList = z
    .array(CategoryInput)
    .max(64)
    .transform((ids) => normaliseCategoryIds(ids))

  export function normalizeCategories(values: readonly string[] | null | undefined): Category[] {
    return normaliseCategoryIds(Array.isArray(values) ? values : [])
  }

  export const PackRef = z
    .object({
      version: z.string().min(1).max(64),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
    })
    .meta({ ref: "WebCategoryPackRef" })
  export type PackRef = z.infer<typeof PackRef>

  export const ThreatFeedPackRef = z
    .object({
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
      entryCount: z.number().int().nonnegative(),
      updatedAt: z.string().datetime(),
    })
    .meta({ ref: "WebThreatFeedPackRef" })
  export type ThreatFeedPackRef = z.infer<typeof ThreatFeedPackRef>

  export const Info = z
    .object({
      id: z.string().uuid(),
      tenantId: z.string().uuid(),
      mode: z.enum(["blocklist", "allowlist"]).default("blocklist"),
      blockedDomains: z.array(z.string()).default([]),
      blockedCategories: z.array(z.string()).default([]),
      allowedDomains: z.array(z.string()).default([]),
      enabled: z.boolean().default(true),
      enforcement: Enforcement.default("enforce"),
      recordSearchTerms: z.boolean().default(false),
      allowLocalServices: z.boolean().default(true),
      createdAt: z.string().datetime(),
      updatedAt: z.string().datetime(),
    })
    .meta({ ref: "WebSearchPolicy" })

  export type Info = z.infer<typeof Info>

  export const Update = z
    .object({
      mode: z.enum(["blocklist", "allowlist"]).optional(),
      blockedDomains: DomainList.optional(),
      blockedCategories: CategoryList.optional(),
      allowedDomains: DomainList.optional(),
      enabled: z.boolean().optional(),
      enforcement: Enforcement.optional(),
      recordSearchTerms: z.boolean().optional(),
      allowLocalServices: z.boolean().optional(),
    })
    .meta({ ref: "WebSearchPolicyUpdate" })

  export type Update = z.infer<typeof Update>

  export const Managed = z
    .object({
      mode: z.enum(["blocklist", "allowlist"]),
      blockedDomains: z.array(z.string()),
      allowedDomains: z.array(z.string()),
      blockedCategories: z.array(z.string()),
      categoryPack: PackRef.nullable(),
      threatFeedPack: ThreatFeedPackRef.nullable(),
      enabled: z.boolean(),
      enforcement: Enforcement,
      recordSearchTerms: z.boolean(),
      allowLocalServices: z.boolean(),
    })
    .meta({ ref: "WebSearchPolicyManaged" })

  export type Managed = z.infer<typeof Managed>

  export type DomainPattern = PolicyDomainPattern

  export function toAsciiHost(host: string): string {
    return toAsciiPolicyHost(host)
  }

  export function parsePattern(raw: string): DomainPattern {
    return parseDomainPattern(raw)
  }

  export function normalizeDomain(domain: string): string {
    return normaliseDomainPattern(domain)
  }

  export function normalizeDomainList(domains: readonly string[]): string[] {
    return normaliseDomainPatterns(domains)
  }

  export function extractHostname(url: string): string | null {
    return urlHostname(url)
  }

  export function matchesDomain(hostname: string, pattern: string): boolean {
    return hostMatches(hostname, pattern)
  }

  export interface ManagedPacks {
    readonly categoryPack: PackRef | null
    readonly threatFeedPack: ThreatFeedPackRef | null
  }

  export const NO_PACKS: ManagedPacks = Object.freeze({ categoryPack: null, threatFeedPack: null })

  export function toManaged(row: Info, packs: ManagedPacks = NO_PACKS): Managed {
    return {
      mode: row.mode,
      blockedDomains: normalizeDomainList(row.blockedDomains),
      allowedDomains: normalizeDomainList(row.allowedDomains),
      blockedCategories: normalizeCategories(row.blockedCategories),
      categoryPack: packs.categoryPack,
      threatFeedPack: packs.threatFeedPack,
      enabled: row.enabled,
      enforcement: row.enforcement,
      recordSearchTerms: row.recordSearchTerms,
      allowLocalServices: row.allowLocalServices,
    }
  }

  export function isBlocked(url: string, policy: Managed): boolean {
    if (!policy.enabled) return false
    const hostname = extractHostname(url)
    if (!hostname) return false
    if (policy.allowedDomains.some((pattern) => matchesDomain(hostname, pattern))) return false
    if (policy.mode === "allowlist") return true
    return policy.blockedDomains.some((pattern) => matchesDomain(hostname, pattern))
  }
}
