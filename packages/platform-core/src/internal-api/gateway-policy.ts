import z from "zod"
import { EnrollmentProtocol } from "../enrollment/protocol"
import { UserKeyDocuments } from "../enrollment/user-key-documents"
import { AdvisorConfig } from "../schemas/advisor-config"
import { LanguagePolicy } from "../schemas/language-policy"
import { MemoryConfig } from "../schemas/memory-config"
import { SecurityConfig } from "../schemas/security-config"
import { WebSearchPolicy } from "../schemas/web-search-policy"
import { InternalRoute } from "./route"
import { TrustedIssuersDocument } from "./trusted-issuers"

export namespace GatewayPolicyApi {
  export const CONTENT_FILTER_PROMPT_MAX_LENGTH = 2_000_000

  export const AdvisorConfigResponse = z.strictObject({ data: AdvisorConfig.Managed.strict() })

  export const AttachmentPolicy = z.strictObject({
    enabled: z.boolean(),
    maxFileBytes: z.number().int().positive(),
    maxTotalBytes: z.number().int().positive(),
    maxFileCount: z.number().int().nonnegative(),
    allowedMimeTypes: z.array(z.string().min(1)),
  })
  export type AttachmentPolicy = z.infer<typeof AttachmentPolicy>
  export const AttachmentPolicyResponse = z.strictObject({ data: AttachmentPolicy })

  export const ContextPolicyResponse = z.strictObject({ data: MemoryConfig.ContextPolicy.strict() })

  export const LanguagePolicyResponse = z.strictObject({ data: LanguagePolicy.Managed.strict() })

  export const WebAccessPolicyResponse = z.strictObject({ data: WebSearchPolicy.Managed.strict() })

  export const DlpConfig = SecurityConfig.Info.pick({
    pciProtection: true,
    piiProtection: true,
    termMasking: true,
    customPatterns: true,
    secretScanning: true,
    injectionDetection: true,
    allowlist: true,
  })
    .extend({
      canaryTokens: z.strictObject({
        enabled: z.boolean(),
        action: SecurityConfig.CanaryAction,
        plant: z.string().regex(/^egc_[a-z2-7]{26}$/).nullable(),
        digests: z
          .array(z.string().regex(/^[0-9a-f]{64}$/))
          .max(500),
      }),
    })
    .strict()
  export const DlpConfigResponse = z.strictObject({ data: DlpConfig })

  export const InstructionsResponse = z.strictObject({
    data: z.strictObject({
      instructions: z.array(z.string()),
      totalBytes: z.number().int().nonnegative(),
    }),
  })

  export const PolicyEvaluateRequest = z.strictObject({
    prompt: z.string().max(CONTENT_FILTER_PROMPT_MAX_LENGTH),
  })
  export const PolicyDecision = z.union([
    z.strictObject({ allow: z.literal(true) }),
    z.strictObject({ allow: z.literal(false) }),
  ])
  export const PolicyEvaluateResponse = z.strictObject({ data: PolicyDecision })

  export const RevocationFeedQuery = z
    .strictObject({
      cursor: EnrollmentProtocol.FeedCursor.optional(),
      since: z.string().max(64).optional(),
      limit: z.coerce.number().int().min(1).max(EnrollmentProtocol.MAX_FEED_PAGE).default(500),
    })
    .refine((query) => query.since === undefined || query.cursor === undefined, {
      message: "since cannot be combined with a cursor",
    })
  export type RevocationFeedQuery = z.infer<typeof RevocationFeedQuery>

  export const RevocationFeedResponse = UserKeyDocuments.RevocationFeedV2

  export const WebCategoryPackParams = z.strictObject({ sha256: z.string().regex(/^[0-9a-f]{64}$/) })

  const gateway = (id: string, rest: Omit<InternalRoute.DefinitionInput, "id" | "caller" | "callee">) =>
    InternalRoute.define({ id: `gateway.${id}`, caller: "gateway", callee: "console", ...rest })

  export const routes = [
    gateway("advisorConfig", {
      method: "GET",
      path: "/internal/v1/gateway/advisor-config",
      response: AdvisorConfigResponse,
      responseKind: "json",
    }),
    gateway("attachmentPolicy", {
      method: "GET",
      path: "/internal/v1/gateway/attachment-policy",
      response: AttachmentPolicyResponse,
      responseKind: "json",
    }),
    gateway("contextPolicy", {
      method: "GET",
      path: "/internal/v1/gateway/context-policy",
      response: ContextPolicyResponse,
      responseKind: "json",
    }),
    gateway("dlpConfig", {
      method: "GET",
      path: "/internal/v1/gateway/dlp-config",
      response: DlpConfigResponse,
      responseKind: "json",
    }),
    gateway("languagePolicy", {
      method: "GET",
      path: "/internal/v1/gateway/language-policy",
      response: LanguagePolicyResponse,
      responseKind: "json",
    }),
    gateway("webAccessPolicy", {
      method: "GET",
      path: "/internal/v1/gateway/web-access-policy",
      response: WebAccessPolicyResponse,
      responseKind: "json",
    }),
    gateway("instructions", {
      method: "GET",
      path: "/internal/v1/gateway/instructions",
      response: InstructionsResponse,
      responseKind: "json",
    }),
    gateway("policy.evaluate", {
      method: "POST",
      path: "/internal/v1/gateway/policy-evaluations",
      request: PolicyEvaluateRequest,
      response: PolicyEvaluateResponse,
      responseKind: "json",
    }),
    gateway("trustedIssuers", {
      method: "GET",
      path: "/internal/v1/gateway/trusted-issuers",
      response: TrustedIssuersDocument.Document,
      responseKind: "signed-json",
    }),
    gateway("enrollmentRevocations", {
      method: "GET",
      path: "/internal/v1/gateway/enrollment-revocations",
      query: RevocationFeedQuery,
      response: RevocationFeedResponse,
      responseKind: "signed-json",
    }),
    gateway("webCategoryPack", {
      method: "GET",
      path: "/internal/v1/gateway/web-category-packs/{sha256}",
      responseKind: "bytes",
    }),
  ] as const
}
