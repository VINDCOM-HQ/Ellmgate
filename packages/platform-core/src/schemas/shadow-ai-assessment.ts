import z from "zod"
import { ShadowAi } from "./shadow-ai"
import { ShadowAiCatalogue } from "./shadow-ai-catalogue"

export namespace ShadowAiAssessment {
  export const MAX_VERDICTS = 2000
  export const MAX_REASON_LENGTH = 500
  export const MAX_RISK_ACCEPTANCE_DAYS = 365
  export const MAX_REMEDIATED_LISTED = 100

  export const Decision = z.enum(["approved", "unapproved"])
  export type Decision = z.infer<typeof Decision>

  export const Verdict = z.enum(["approved", "unapproved", "unclassified"])
  export type Verdict = z.infer<typeof Verdict>

  export const Enforcement = z.enum(["enforced", "partial", "not_enforceable"])
  export type Enforcement = z.infer<typeof Enforcement>

  export const Gap = z.enum(["tool_policy", "mcp_servers", "bypass_modes"])
  export type Gap = z.infer<typeof Gap>

  export const Owner = z.enum(["ellmgate", "organisation"])
  export type Owner = z.infer<typeof Owner>

  export const Route = z.enum(["mdm", "edr", "swg", "browser_policy", "ide_policy", "gateway", "user"])
  export type Route = z.infer<typeof Route>

  export const Status = z.enum(["open", "acknowledged", "in_progress", "remediated", "risk_accepted", "false_positive"])
  export type Status = z.infer<typeof Status>

  export const SettableStatus = Status.exclude(["remediated"])
  export type SettableStatus = z.infer<typeof SettableStatus>

  export const ACTIVE_STATUSES: ReadonlySet<Status> = new Set(["open", "acknowledged", "in_progress"])

  export const Lifecycle = z.strictObject({
    status: Status,
    reason: z.string().max(MAX_REASON_LENGTH).optional(),
    expiresAt: z.string().datetime().optional(),
    updatedAt: z.string().datetime().optional(),
  })
  export type Lifecycle = z.infer<typeof Lifecycle>

  export const Assessment = z.strictObject({
    lifecycle: Lifecycle,
    verdict: Verdict,
    enforcement: Enforcement,
    gaps: z.array(Gap).max(Gap.options.length),
    owner: Owner,
    routes: z.array(Route).min(1).max(Route.options.length),
    needsAction: z.boolean(),
  })
  export type Assessment = z.infer<typeof Assessment>

  export function classifiable(catalogueId: string): boolean {
    const bare = ShadowAiCatalogue.isCustomId(catalogueId)
      ? catalogueId.slice(ShadowAiCatalogue.CUSTOM_PREFIX.length)
      : catalogueId
    return bare.split(".")[1] !== ShadowAiCatalogue.UNCLASSIFIED_VENDOR
  }

  export const ClassifiableId = ShadowAiCatalogue.Id.refine(
    classifiable,
    "Unclassified findings cannot be given a verdict; add a catalogue entry for them first",
  )

  export const Reason = z
    .string()
    .trim()
    .min(1)
    .max(MAX_REASON_LENGTH)
    .regex(/^[^\u0000-\u001f\u007f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]+$/)

  export const VerdictBody = z.strictObject({
    decision: Decision,
    reason: Reason.optional(),
  })
  export type VerdictBody = z.infer<typeof VerdictBody>

  export const VerdictRecord = z.strictObject({
    catalogueId: ClassifiableId,
    decision: Decision,
    reason: Reason.optional(),
    updatedAt: z.string().datetime(),
  })
  export type VerdictRecord = z.infer<typeof VerdictRecord>

  export const StateBody = z
    .strictObject({
      componentId: ShadowAi.ComponentId,
      status: SettableStatus,
      reason: Reason.optional(),
      expiresAt: z.string().datetime().optional(),
    })
    .superRefine((body, context) => {
      if (body.status === "risk_accepted" && (body.reason === undefined || body.expiresAt === undefined))
        context.addIssue({
          code: "custom",
          path: ["expiresAt"],
          message: "Accepting a risk needs a reason and an expiry",
        })
      if (body.status === "false_positive" && body.reason === undefined)
        context.addIssue({ code: "custom", path: ["reason"], message: "A false positive needs a reason" })
      if (body.status !== "risk_accepted" && body.expiresAt !== undefined)
        context.addIssue({ code: "custom", path: ["expiresAt"], message: "Only an accepted risk expires" })
    })
  export type StateBody = z.infer<typeof StateBody>

  export const RemediatedComponent = z.strictObject({
    componentId: ShadowAi.ComponentId,
    catalogueId: ShadowAiCatalogue.Id,
    name: z.string().max(128),
    source: ShadowAi.Source,
    remediatedAt: z.string().datetime(),
  })
  export type RemediatedComponent = z.infer<typeof RemediatedComponent>

  export const AssessedFinding = ShadowAi.StoredFinding.extend({ assessment: Assessment })
  export type AssessedFinding = z.infer<typeof AssessedFinding>

  export const AssessedAgent = ShadowAi.AgentFindings.extend({
    findings: z.array(AssessedFinding),
    remediated: z.array(RemediatedComponent).max(MAX_REMEDIATED_LISTED),
  })
  export type AssessedAgent = z.infer<typeof AssessedAgent>

  export const AssessedComponent = ShadowAi.FleetComponent.extend({
    verdict: Verdict,
    needsActionDevices: z.number().int().min(0),
  })
  export type AssessedComponent = z.infer<typeof AssessedComponent>

  export const AssessedSummary = ShadowAi.FleetSummary.extend({
    components: z.array(AssessedComponent),
    needsAction: z.number().int().min(0),
  })
  export type AssessedSummary = z.infer<typeof AssessedSummary>
}
