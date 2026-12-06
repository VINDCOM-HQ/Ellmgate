import { z } from "zod"
import {
  categoryDefinition,
  explainHost,
  normaliseCategoryId,
  reasonDetail,
  toAsciiHost,
  urlHostname,
  type AllowBasis,
  type CategoryPack,
  type DenialCode,
  type SafetyNet,
} from "@ellmgate-ai/web-categories"
import type { WebSearchPolicy } from "@vindcom/platform-core/schemas/web-search-policy"

export const DomainTestRequest = z
  .object({
    target: z
      .string()
      .trim()
      .min(1)
      .max(2048)
      .refine((value) => !/[\u0000-\u001f\u007f]/.test(value), "must not contain control characters"),
  })
  .strict()
export type DomainTestRequest = z.infer<typeof DomainTestRequest>

export type DomainTestVerdict =
  | "allowed"
  | "allowed_by_allowlist"
  | "allowed_by_safety_net"
  | "allowed_policy_off"
  | "blocked_custom_domain"
  | "blocked_category"
  | "blocked_threat_feed"
  | "blocked_unrecognised_host"
  | "blocked_not_allowlisted"

export interface DomainTestCategory {
  readonly id: string
  readonly label: string
}

export interface DomainTestResult {
  readonly host: string
  readonly verdict: DomainTestVerdict
  readonly outcome: "allow" | "block" | "would_block"
  readonly detail: DenialCode | null
  readonly blockingCategory: DomainTestCategory | null
  readonly matchedPattern: string | null
  readonly categories: readonly DomainTestCategory[]
  readonly safetyNet: boolean
  readonly threatFeed: boolean
  readonly enforcement: "enforce" | "observe"
  readonly mode: "blocklist" | "allowlist"
  readonly packVersion: string | null
}

export interface DomainTestContext {
  readonly policy: WebSearchPolicy.Managed
  readonly pack: CategoryPack | null
  readonly packVersion: string | null
  readonly safetyNet: SafetyNet
  readonly threatFeed: CategoryPack | null
}

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i

export function targetHost(target: string): string | null {
  const trimmed = target.trim()
  const host = SCHEME.test(trimmed) ? urlHostname(trimmed) : toAsciiHost(trimmed.split(/[/?#]/, 1)[0] ?? "")
  if (host === null || host === "" || /[\s@\\]/.test(host)) return null
  return host
}

function describeCategory(id: string): DomainTestCategory {
  const canonical = normaliseCategoryId(id)
  return { id, label: canonical === null ? id : categoryDefinition(canonical).label }
}

const ALLOW_VERDICTS: Record<AllowBasis, DomainTestVerdict> = {
  disabled: "allowed_policy_off",
  invalid_host: "allowed",
  allowed_domain: "allowed_by_allowlist",
  safety_net: "allowed_by_safety_net",
  no_match: "allowed",
}

export function testDomain(context: DomainTestContext, host: string): DomainTestResult {
  const { policy } = context
  const explanation = explainHost(
    {
      enabled: policy.enabled,
      mode: policy.mode,
      enforcement: policy.enforcement,
      allowedDomains: policy.allowedDomains,
      blockedDomains: policy.blockedDomains,
      enabledCategories: policy.blockedCategories,
      safetyNet: context.safetyNet,
      pack: context.pack,
      threatFeed: context.threatFeed,
    },
    host,
  )
  const { decision } = explanation
  const base = {
    host: explanation.host ?? host,
    outcome: decision.outcome,
    matchedPattern: explanation.matchedPattern,
    categories: explanation.categories.map(describeCategory),
    safetyNet: explanation.safetyNet,
    threatFeed: explanation.threatFeed,
    enforcement: policy.enforcement,
    mode: policy.mode,
    packVersion: context.packVersion,
  }
  if (decision.outcome === "allow") {
    return {
      ...base,
      verdict: ALLOW_VERDICTS[explanation.allowBasis ?? "no_match"],
      detail: null,
      blockingCategory: null,
    }
  }
  const { reason } = decision
  const verdict: DomainTestVerdict =
    reason.kind === "custom_domain"
      ? "blocked_custom_domain"
      : reason.kind === "category"
        ? "blocked_category"
        : reason.kind === "threat_feed"
          ? "blocked_threat_feed"
          : reason.kind === "unrecognised_host"
            ? "blocked_unrecognised_host"
            : "blocked_not_allowlisted"
  return {
    ...base,
    verdict,
    detail: reasonDetail(reason),
    blockingCategory: reason.kind === "category" ? describeCategory(reason.category) : null,
  }
}
