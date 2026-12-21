import z from "zod"
import { sha256 } from "@noble/hashes/sha2"
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils"

export namespace AgentHarness {
  export const TOOL_GUIDANCE_MAX = 64

  export const ClientApp = z.enum(["desktop", "tui", "vscode", "webui", "bots"])
  export type ClientApp = z.infer<typeof ClientApp>

  export const AgentName = z
    .string()
    .min(1)
    .max(128)
    .regex(/^[a-z0-9][a-z0-9-]*$/)

  export const CUSTOM_PERSONAS_TARGET = "@custom-personas"

  export const ToolName = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/)

  export const ToolSetEntry = z.string().regex(/^(?:[A-Za-z0-9_.:-]{1,128}|[A-Za-z0-9_.:-]{1,126}:\*)$/)

  export const Delegation = z.strictObject({
    targets: z.array(z.string().min(1).max(128)).max(32).optional(),
    maxDepth: z.number().int().min(0).max(2).optional(),
    maxParallel: z.number().int().min(1).max(16).optional(),
    mode: z.enum(["read_only", "write"]).default("write"),
    requireScope: z.boolean().default(false),
  })
  export type Delegation = z.infer<typeof Delegation>

  export const CheckScriptName = z.string().regex(/^[a-z0-9-]{1,64}$/)

  export const CheckScript = z.strictObject({
    name: CheckScriptName,
    interpreter: z.enum(["sh", "bash", "pwsh", "python", "node"]),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    content: z.string().max(65_536),
  })
  export type CheckScript = z.infer<typeof CheckScript>

  export const Trigger = z.strictObject({
    event: z.enum(["file_changed", "subagent_finished", "check_failed", "before_finish"]),
    action: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("run_script"), script: CheckScriptName }),
      z.strictObject({ kind: z.literal("delegate_check"), persona: AgentName, prompt: z.string().max(2000) }),
      z.strictObject({ kind: z.literal("remind"), text: z.string().max(500) }),
    ]),
  })
  export type Trigger = z.infer<typeof Trigger>

  export const Limits = z.strictObject({
    maxSteps: z.number().int().min(1).max(200).optional(),
    wallTimeMinutes: z.number().int().min(1).max(1440).optional(),
    maxRetries: z.number().int().min(0).max(10).optional(),
  })
  export type Limits = z.infer<typeof Limits>

  export const Improvement = z.strictObject({
    mode: z.enum(["off", "offer", "automatic"]).default("off"),
    candidates: z.number().int().min(1).max(4).default(2),
    spendCeilingUsd: z.number().positive().max(1000).optional(),
  })
  export type Improvement = z.infer<typeof Improvement>

  export const Lessons = z.strictObject({
    enabled: z.boolean().default(false),
    maxKept: z.number().int().min(0).max(50).default(20),
  })
  export type Lessons = z.infer<typeof Lessons>

  const ToolGuidance = z
    .record(ToolName, z.string().max(1000))
    .refine((guidance) => Object.keys(guidance).length <= TOOL_GUIDANCE_MAX, {
      message: `tool guidance holds at most ${TOOL_GUIDANCE_MAX} tools`,
    })

  export const Definition = z.strictObject({
    version: z.number().int().min(1),
    workingRules: z.string().max(4000).optional(),
    toolSet: z.array(ToolSetEntry).max(128).optional(),
    toolGuidance: ToolGuidance.optional(),
    delegation: Delegation.optional(),
    skills: z.array(z.string().max(128)).max(32).optional(),
    checkScripts: z.array(CheckScript).max(16).optional(),
    triggers: z.array(Trigger).max(16).optional(),
    limits: Limits.optional(),
    improvement: Improvement.optional(),
    lessons: Lessons.optional(),
  })
  export type Definition = z.infer<typeof Definition>

  export const AUDIENCE_IDS_MAX = 500

  const Ids = z.array(z.string().uuid()).max(AUDIENCE_IDS_MAX)

  export const Audience = z.strictObject({
    userIds: Ids.optional(),
    roleIds: Ids.optional(),
    departmentIds: Ids.optional(),
  })
  export type Audience = z.infer<typeof Audience>

  export const Availability = Audience.extend({
    apps: z.array(ClientApp).max(ClientApp.options.length).optional(),
  })
  export type Availability = z.infer<typeof Availability>

  export function contentDigest(content: string): string {
    return bytesToHex(sha256(utf8ToBytes(content)))
  }

  export function mismatchedDigests(definition: Definition): readonly number[] {
    return (definition.checkScripts ?? []).flatMap((script, index) =>
      contentDigest(script.content) === script.digest ? [] : [index],
    )
  }
}
