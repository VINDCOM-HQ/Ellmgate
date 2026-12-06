import type { z } from "zod"
import type {
  zCreateSessionExportRequest,
  zCreateSessionExportResponse,
  zGetSessionExportPolicyResponse,
  zListSessionExportsResponse,
  zPreviewSessionExportResponse,
  zSearchSessionExportAudienceResponse,
} from "@ellmgate-ai/sdk/engine-zod"

export namespace EngineExport {
  export const AUDIENCE_QUERY_MAX_CHARS = 100

  export type PolicyStatus = z.infer<typeof zGetSessionExportPolicyResponse>["data"]
  export type Policy = PolicyStatus["policy"]
  export type Purpose = Policy["allowedPurposes"][number]
  export type Preview = z.infer<typeof zPreviewSessionExportResponse>["data"]
  export type CreateRequest = z.infer<typeof zCreateSessionExportRequest>
  export type Audience = Required<NonNullable<CreateRequest["audience"]>>
  export type Receipt = z.infer<typeof zCreateSessionExportResponse>["data"]
  export type SummaryList = z.infer<typeof zListSessionExportsResponse>
  export type AudienceCandidates = z.infer<typeof zSearchSessionExportAudienceResponse>["data"]
}
