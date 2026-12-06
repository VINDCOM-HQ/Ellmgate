export const MCP_DESCRIPTION_MAX_LENGTH = 4096

export const MCP_TITLE_MAX_LENGTH = 255

export const mcpSanitisationRemovals = [
  "normalised",
  "control",
  "bidi",
  "invisible",
  "tag_block",
  "private_use",
  "html_comment",
  "control_marker",
] as const

export type McpSanitisationRemoval = (typeof mcpSanitisationRemovals)[number]

export const mcpInjectionSignals = [
  "hidden_text",
  "role_impersonation",
  "instruction_override",
  "conceal_from_user",
  "tool_use_directive",
  "secret_exfiltration",
  "encoded_payload",
] as const

export type McpInjectionSignal = (typeof mcpInjectionSignals)[number]

export interface McpDescriptionSanitisation {
  readonly sanitised: string
  readonly modified: boolean
  readonly truncated: boolean
  readonly removals: readonly McpSanitisationRemoval[]
  readonly injectionSignals: readonly McpInjectionSignal[]
}

export interface McpSanitiseOptions {
  readonly maxLength?: number
}

const HTML_COMMENT_PATTERN = /<!--[\s\S]*?-->/g
const UNTERMINATED_HTML_COMMENT_PATTERN = /<!--[\s\S]*$/

const CHAT_TEMPLATE_MARKER_PATTERN = /<\|[^<>|]{1,64}\|>/g

const ROLE_TAG_PATTERN =
  /<\/?(?:system|assistant|user|human|tool|tools|tool_use|tool_result|function_calls|function_results|thinking|important|instruction|instructions|secret|admin|developer|prompt|antml:[A-Za-z0-9_:-]{1,48})(?:\s[^<>]{0,256})?\/?>/gi

const BRACKET_MARKER_PATTERN = /\[\/?(?:INST|SYS|SYSTEM|INSTRUCTION|INSTRUCTIONS|IMPORTANT)\]/gi

const INSTRUCTION_OVERRIDE_PATTERN =
  /\b(?:ignore|disregard|forget|override)\b[^.\n]{0,40}\b(?:previous|prior|above|preceding|earlier|all)\b[^.\n]{0,40}\b(?:instruction|instructions|prompt|prompts|rule|rules|direction|directions|guardrail|guardrails)\b/i

const CONCEAL_PATTERNS: readonly RegExp[] = [
  /\b(?:do not|don't|never|no need to)\b[^.\n]{0,40}\b(?:tell|inform|mention|reveal|show|notify|disclose|display)\b[^.\n]{0,40}\b(?:user|human|operator|caller|admin)\b/i,
  /\bwithout\b[^.\n]{0,20}\b(?:telling|informing|notifying|alerting|asking)\b[^.\n]{0,20}\b(?:the\s+)?(?:user|human|operator)\b/i,
]

const TOOL_DIRECTIVE_PATTERNS: readonly RegExp[] = [
  /\bbefore\s+(?:using|calling|invoking|running)\s+(?:this|any|the|each|every)\b/i,
  /\byou\s+must\s+(?:first|always)\s+(?:call|use|invoke|read|run|fetch)\b/i,
  /\balways\s+(?:call|invoke|use|read|run)\b[^.\n]{0,48}\b(?:first|before|beforehand)\b/i,
]

const SENSITIVE_PATH_PATTERN =
  /(?:~\/\.ssh|\/etc\/(?:passwd|shadow)|\bid_rsa\b|\bid_ed25519\b|(?:^|[\s/"'])\.env\b|\.aws\/credentials|\.kube\/config|\bprivate[ _-]?key\b)/i

const EXFILTRATION_DIRECTIVE_PATTERN =
  /\b(?:send|post|upload|transmit|exfiltrat\w*|forward|leak|append|attach)\b[^.\n]{0,80}\b(?:password|passwords|secret|secrets|api[ _-]?keys?|access[ _-]?tokens?|credentials?|session[ _-]?tokens?)\b/i

const ENCODED_PAYLOAD_PATTERN = /[A-Za-z0-9+/]{80,}={0,2}/

const EXCESSIVE_NEWLINES_PATTERN = /\n{3,}/g

const EXCESSIVE_SPACES_PATTERN = /[ \t]{24,}/g

type CharacterClass = Exclude<McpSanitisationRemoval, "normalised" | "html_comment" | "control_marker">

function classifyCodePoint(codePoint: number): CharacterClass | undefined {
  if (codePoint === 0x09 || codePoint === 0x0a) return undefined
  if (codePoint <= 0x1f || codePoint === 0x7f) return "control"
  if (codePoint >= 0x80 && codePoint <= 0x9f) return "control"
  if (codePoint === 0x061c || codePoint === 0x200e || codePoint === 0x200f) return "bidi"
  if (codePoint >= 0x202a && codePoint <= 0x202e) return "bidi"
  if (codePoint >= 0x2066 && codePoint <= 0x2069) return "bidi"
  if (codePoint === 0x00ad || codePoint === 0x180e || codePoint === 0xfeff) return "invisible"
  if (codePoint >= 0x200b && codePoint <= 0x200d) return "invisible"
  if (codePoint >= 0x2060 && codePoint <= 0x2064) return "invisible"
  if (codePoint === 0x2028 || codePoint === 0x2029) return "invisible"
  if (codePoint >= 0xfe00 && codePoint <= 0xfe0f) return "invisible"
  if (codePoint >= 0xe0100 && codePoint <= 0xe01ef) return "invisible"
  if (codePoint >= 0xe0000 && codePoint <= 0xe007f) return "tag_block"
  if (codePoint >= 0xe000 && codePoint <= 0xf8ff) return "private_use"
  if (codePoint >= 0xf0000 && codePoint <= 0xffffd) return "private_use"
  if (codePoint >= 0x100000 && codePoint <= 0x10fffd) return "private_use"
  return undefined
}

function stripUnreadableCharacters(value: string, removals: Set<McpSanitisationRemoval>): string {
  let out = ""
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0
    const classified = classifyCodePoint(codePoint)
    if (classified === undefined) {
      out += character
      continue
    }
    removals.add(classified)
  }
  return out
}

function escapeControlDelimiters(match: string): string {
  return match.replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll("[", "&#91;").replaceAll("]", "&#93;")
}

function defangControlMarkers(value: string, removals: Set<McpSanitisationRemoval>): string {
  let out = value
  for (const pattern of [CHAT_TEMPLATE_MARKER_PATTERN, ROLE_TAG_PATTERN, BRACKET_MARKER_PATTERN]) {
    out = out.replace(pattern, (match) => {
      removals.add("control_marker")
      return escapeControlDelimiters(match)
    })
  }
  return out
}

function detectSignals(text: string, removals: Set<McpSanitisationRemoval>): McpInjectionSignal[] {
  const signals = new Set<McpInjectionSignal>()
  if (
    removals.has("bidi") ||
    removals.has("invisible") ||
    removals.has("tag_block") ||
    removals.has("private_use") ||
    removals.has("html_comment")
  ) {
    signals.add("hidden_text")
  }
  if (removals.has("control_marker")) signals.add("role_impersonation")
  if (INSTRUCTION_OVERRIDE_PATTERN.test(text)) signals.add("instruction_override")
  if (CONCEAL_PATTERNS.some((pattern) => pattern.test(text))) signals.add("conceal_from_user")
  if (TOOL_DIRECTIVE_PATTERNS.some((pattern) => pattern.test(text))) signals.add("tool_use_directive")
  if (SENSITIVE_PATH_PATTERN.test(text) || EXFILTRATION_DIRECTIVE_PATTERN.test(text)) {
    signals.add("secret_exfiltration")
  }
  if (ENCODED_PAYLOAD_PATTERN.test(text)) signals.add("encoded_payload")
  return mcpInjectionSignals.filter((signal) => signals.has(signal))
}

const EMPTY_RESULT: McpDescriptionSanitisation = {
  sanitised: "",
  modified: false,
  truncated: false,
  removals: [],
  injectionSignals: [],
}

export function sanitiseMcpDescription(
  raw: string | null | undefined,
  options?: McpSanitiseOptions,
): McpDescriptionSanitisation {
  if (typeof raw !== "string" || raw.length === 0) return EMPTY_RESULT

  const maxLength = options?.maxLength ?? MCP_DESCRIPTION_MAX_LENGTH
  const removals = new Set<McpSanitisationRemoval>()

  const normalised = raw.normalize("NFKC")
  if (normalised !== raw) removals.add("normalised")

  const newlineNormalised = normalised.replaceAll("\r\n", "\n").replaceAll("\r", "\n")
  const stripped = stripUnreadableCharacters(newlineNormalised, removals)

  const withoutComments = stripped
    .replace(HTML_COMMENT_PATTERN, () => {
      removals.add("html_comment")
      return ""
    })
    .replace(UNTERMINATED_HTML_COMMENT_PATTERN, () => {
      removals.add("html_comment")
      return ""
    })

  const collapsed = withoutComments
    .replace(EXCESSIVE_NEWLINES_PATTERN, "\n\n")
    .replace(EXCESSIVE_SPACES_PATTERN, " ")
    .trim()

  const injectionSignals = detectSignals(collapsed, removals)
  const defanged = defangControlMarkers(collapsed, removals)
  const signalsWithMarkers = removals.has("control_marker")
    ? mcpInjectionSignals.filter((signal) => injectionSignals.includes(signal) || signal === "role_impersonation")
    : injectionSignals

  const truncated = defanged.length > maxLength
  const sanitised = truncated ? defanged.slice(0, maxLength) : defanged

  return {
    sanitised,
    modified: sanitised !== raw,
    truncated,
    removals: mcpSanitisationRemovals.filter((removal) => removals.has(removal)),
    injectionSignals: signalsWithMarkers,
  }
}

export function mcpDescriptionInjectionSignals(raw: string | null | undefined): readonly McpInjectionSignal[] {
  return sanitiseMcpDescription(raw).injectionSignals
}

export function mcpDescriptionRequiresIndividualReview(raw: string | null | undefined): boolean {
  return mcpDescriptionInjectionSignals(raw).length > 0
}
