import { z } from "zod"
import { MemoryPolicy } from "@vindcom/platform-core/schemas/memory-policy"
import type { SettingRowCopy } from "#lib/components/settings/setting-row.ts"

export type WorkspaceMemoryKey =
  | "enabled"
  | "retentionDays"
  | "maxFactsPerWorkspace"
  | "disallowedHalls"
  | "digestTokens"

export type WorkspaceMemoryCopy = SettingRowCopy & {
  readonly details: readonly string[]
  readonly appliesTo: "Desktop, terminal, VS Code"
}

const APPLIES_TO = "Desktop, terminal, VS Code"

export const WORKSPACE_MEMORY_COPY: Record<WorkspaceMemoryKey, WorkspaceMemoryCopy> = {
  enabled: {
    label: "Workspace memory",
    help: "Lets the agent save short facts about a project on each person's computer and recall them in later conversations.",
    details: [
      "Facts are things like preferences, decisions and who owns what.",
      "Facts stay on each person's computer, encrypted and tied to their sign-in, and are never shared with other people or projects.",
      "Facts that look like secrets are refused. Each new category asks the person before anything is saved. Off by default.",
    ],
    appliesTo: APPLIES_TO,
  },
  retentionDays: {
    label: "Forget facts after",
    help: "Removes facts older than this many days.",
    details: [`Leave blank to keep facts until people remove them. Up to ${MemoryPolicy.RETENTION_DAYS_MAX} days.`],
    appliesTo: APPLIES_TO,
  },
  maxFactsPerWorkspace: {
    label: "Facts per project",
    help: "The most facts a person can keep for one project.",
    details: [
      "New facts are refused once the limit is reached.",
      `Leave blank for no limit. Up to ${MemoryPolicy.MAX_FACTS_MAX.toLocaleString("en-GB")}.`,
    ],
    appliesTo: APPLIES_TO,
  },
  disallowedHalls: {
    label: "Blocked categories",
    help: "Categories the agent may not save to, one per line or separated by commas.",
    details: [
      "For example personal or customers.",
      "Facts already saved in a blocked category are no longer recalled or shown to the model.",
      `Up to ${MemoryPolicy.HALLS_MAX} categories of letters, numbers, spaces, hyphens and underscores, each up to ${MemoryPolicy.HALL_CHARS_MAX} characters.`,
    ],
    appliesTo: APPLIES_TO,
  },
  digestTokens: {
    label: "Facts shown at the start of each turn",
    help: "How much of a project's saved facts is added to the agent's instructions, in tokens.",
    details: [
      "A token is about four characters.",
      `Leave blank for ${MemoryPolicy.DEFAULTS.digestTokens}. Set 0 to show none; the agent can still search its memory. Up to ${MemoryPolicy.DIGEST_TOKENS_MAX}.`,
    ],
    appliesTo: APPLIES_TO,
  },
}

export type WorkspaceMemoryForm = {
  readonly enabled: boolean
  readonly retentionInput: string
  readonly capInput: string
  readonly hallsInput: string
  readonly digestInput: string
}

export type WorkspaceMemoryErrors = {
  readonly retention: string | null
  readonly cap: string | null
  readonly halls: string | null
  readonly digest: string | null
}

export const INITIAL_WORKSPACE_MEMORY_FORM: WorkspaceMemoryForm = {
  enabled: false,
  retentionInput: "",
  capInput: "",
  hallsInput: "",
  digestInput: "",
}

const HALL_PATTERN = /^[A-Za-z0-9_ -]+$/

function blankWhenZero(value: number): string {
  return value === 0 ? "" : String(value)
}

export function workspaceMemoryFormFromPolicy(policy: MemoryPolicy.Settings): WorkspaceMemoryForm {
  return {
    enabled: policy.enabled,
    retentionInput: blankWhenZero(policy.retentionDays),
    capInput: blankWhenZero(policy.maxFactsPerWorkspace),
    hallsInput: policy.disallowedHalls.join("\n"),
    digestInput: policy.digestTokens === MemoryPolicy.DEFAULTS.digestTokens ? "" : String(policy.digestTokens),
  }
}

function parseWhole(input: string, fallback: number, max: number): number | null {
  const trimmed = input.trim()
  if (trimmed === "") return fallback
  if (!/^\d+$/.test(trimmed)) return null
  const value = Number(trimmed)
  return value <= max ? value : null
}

function parseHalls(input: string): string[] {
  return input
    .split(/[\n,]/)
    .map((hall) => hall.trim())
    .filter((hall) => hall.length > 0)
}

function hallsError(input: string): string | null {
  const halls = parseHalls(input)
  if (halls.length > MemoryPolicy.HALLS_MAX) return `Enter at most ${MemoryPolicy.HALLS_MAX} categories.`
  const invalid = halls.find((hall) => hall.length > MemoryPolicy.HALL_CHARS_MAX || !HALL_PATTERN.test(hall))
  return invalid === undefined
    ? null
    : `Categories use letters, numbers, spaces, hyphens and underscores, up to ${MemoryPolicy.HALL_CHARS_MAX} characters.`
}

export function workspaceMemoryErrors(form: WorkspaceMemoryForm): WorkspaceMemoryErrors {
  return {
    retention:
      parseWhole(form.retentionInput, 0, MemoryPolicy.RETENTION_DAYS_MAX) === null
        ? `Enter a whole number of days up to ${MemoryPolicy.RETENTION_DAYS_MAX}, or leave blank.`
        : null,
    cap:
      parseWhole(form.capInput, 0, MemoryPolicy.MAX_FACTS_MAX) === null
        ? `Enter a whole number up to ${MemoryPolicy.MAX_FACTS_MAX}, or leave blank.`
        : null,
    halls: hallsError(form.hallsInput),
    digest:
      parseWhole(form.digestInput, MemoryPolicy.DEFAULTS.digestTokens, MemoryPolicy.DIGEST_TOKENS_MAX) === null
        ? `Enter a whole number of tokens up to ${MemoryPolicy.DIGEST_TOKENS_MAX}, or leave blank.`
        : null,
  }
}

export function isWorkspaceMemoryFormValid(form: WorkspaceMemoryForm): boolean {
  return Object.values(workspaceMemoryErrors(form)).every((error) => error === null)
}

export function buildWorkspaceMemoryRequest(form: WorkspaceMemoryForm): MemoryPolicy.Update {
  return {
    enabled: form.enabled,
    retentionDays: parseWhole(form.retentionInput, 0, MemoryPolicy.RETENTION_DAYS_MAX) ?? 0,
    maxFactsPerWorkspace: parseWhole(form.capInput, 0, MemoryPolicy.MAX_FACTS_MAX) ?? 0,
    disallowedHalls: parseHalls(form.hallsInput),
    digestTokens:
      parseWhole(form.digestInput, MemoryPolicy.DEFAULTS.digestTokens, MemoryPolicy.DIGEST_TOKENS_MAX) ??
      MemoryPolicy.DEFAULTS.digestTokens,
  }
}

const WorkspaceMemoryView = MemoryPolicy.Settings.extend({
  configured: z.boolean(),
  invalid: z.boolean(),
  updatedAt: z.string().nullable(),
})

export type ParsedWorkspaceMemoryView = {
  readonly form: WorkspaceMemoryForm
  readonly invalid: boolean
}

export function parseWorkspaceMemoryView(data: unknown): ParsedWorkspaceMemoryView | null {
  const parsed = WorkspaceMemoryView.safeParse(data)
  if (!parsed.success) return null
  const { configured: _configured, invalid, updatedAt: _updatedAt, ...settings } = parsed.data
  return { form: workspaceMemoryFormFromPolicy(settings), invalid }
}
