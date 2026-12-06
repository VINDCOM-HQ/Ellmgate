export const FILE_RULE_IDS = [
  "comments-ts",
  "comments-svelte",
  "comments-rust",
  "comments-sql",
  "comments-yaml",
  "comments-shell",
  "comments-powershell",
  "comments-toml",
  "comments-dockerfile",
  "comments-rpm-spec",
  "suppressions",
  "banned-ts",
  "banned-svelte",
  "banned-rust",
  "banned-shell",
  "runtime-config",
  "control-bytes",
  "pii",
  "owned-domains",
  "open-source",
  "editions",
  "forbidden-files",
  "file-size",
  "file-lines",
  "brand-hex",
  "private-denylist",
] as const

export const MESSAGE_RULE_IDS = ["commit-msg", "secrets"] as const

export const STEP_RULE_IDS = ["controls", "controls-live"] as const

export type FileRuleId = (typeof FILE_RULE_IDS)[number]
export type MessageRuleId = (typeof MESSAGE_RULE_IDS)[number]
export type StepRuleId = (typeof STEP_RULE_IDS)[number]
export type RuleId = FileRuleId | MessageRuleId | StepRuleId

export const ALL_RULE_IDS: readonly RuleId[] = [...FILE_RULE_IDS, ...MESSAGE_RULE_IDS, ...STEP_RULE_IDS]

export type FileStatus = "added" | "modified" | "renamed" | "existing"

export type ScanFile = {
  readonly path: string
  readonly bytes: Uint8Array
  readonly size: number
  readonly truncated: boolean
  readonly status: FileStatus
  readonly addedLines: ReadonlySet<number> | null
  readonly community: boolean
}

export type Finding = {
  readonly rule: RuleId
  readonly path: string
  readonly line: number
  readonly message: string
  readonly match: string
  readonly display: string
}

export function isFileRuleId(value: string): value is FileRuleId {
  return (FILE_RULE_IDS as readonly string[]).includes(value)
}

export function isRuleId(value: string): value is RuleId {
  return (ALL_RULE_IDS as readonly string[]).includes(value)
}
