export namespace PersonaRouting {
  export type AgentMode = "primary" | "subagent"

  export type ModelRef = { readonly providerId: string; readonly modelId: string }

  export type Condition = {
    readonly type: string
    readonly operator: string
    readonly value: string | number
  }

  export type Rule = {
    readonly conditions: readonly Condition[]
    readonly model: ModelRef
    readonly priority: number
    readonly label?: string
  }

  export type Input = {
    readonly text: string
    readonly agentMode: AgentMode
  }

  export type Signals = {
    readonly messageLength: number
    readonly fileCount: number
    readonly complexityScore: number
  }

  const FILE_REFERENCE = /\b[\w-]+\.(ts|js|tsx|jsx|py|go|rs|java|svelte|vue|css|html|sql|yaml|yml|json|toml|md)\b/g
  const COMPLEX_WORDS =
    /\b(architect|design|refactor|migrate|scale|performance|optimize|debug|investigate|analyze|implement|system|infrastructure|pipeline)\b/i
  const MULTI_STEP_WORDS = /\b(first|then|next|finally|step|phase|stage|additionally)\b/i
  const SUBAGENT = "subagent"

  export function fileCount(text: string): number {
    return new Set(text.match(FILE_REFERENCE) ?? []).size
  }

  function lengthPoints(length: number): number {
    if (length > 2000) return 3
    if (length > 500) return 2
    if (length > 200) return 1
    return 0
  }

  export function complexityScore(text: string, files: number): number {
    const codeBlocks = Math.min(Math.floor((text.match(/```/g) ?? []).length / 2), 3)
    const complex = COMPLEX_WORDS.test(text) ? 2 : 0
    const multiStep = MULTI_STEP_WORDS.test(text) ? 1 : 0
    return lengthPoints(text.length) + codeBlocks + Math.min(files, 3) + complex + multiStep
  }

  export function signals(text: string): Signals {
    const files = fileCount(text)
    return { messageLength: text.length, fileCount: files, complexityScore: complexityScore(text, files) }
  }

  function compareNumeric(actual: number, operator: string, expected: number): boolean {
    switch (operator) {
      case "lt":
        return actual < expected
      case "lte":
        return actual <= expected
      case "gt":
        return actual > expected
      case "gte":
        return actual >= expected
      case "eq":
        return actual === expected
      default:
        return false
    }
  }

  function keywordMatches(condition: Condition, text: string): boolean {
    try {
      const pattern = new RegExp(String(condition.value), "i")
      return condition.operator === "matches" ? pattern.test(text) : !pattern.test(text)
    } catch {
      return false
    }
  }

  function agentModeMatches(condition: Condition, mode: AgentMode): boolean {
    const namesSubagent = String(condition.value) === SUBAGENT
    const runsAsSubagent = mode === SUBAGENT
    return condition.operator === "eq" ? namesSubagent === runsAsSubagent : namesSubagent !== runsAsSubagent
  }

  function conditionMatches(condition: Condition, input: Input, measured: Signals): boolean {
    switch (condition.type) {
      case "message_length":
        return compareNumeric(measured.messageLength, condition.operator, Number(condition.value))
      case "file_count":
        return compareNumeric(measured.fileCount, condition.operator, Number(condition.value))
      case "keyword_match":
        return keywordMatches(condition, input.text)
      case "agent_mode":
        return agentModeMatches(condition, input.agentMode)
      case "complexity_score":
        return compareNumeric(measured.complexityScore, condition.operator, Number(condition.value))
      default:
        return false
    }
  }

  export function route(rules: readonly Rule[], input: Input): ModelRef | null {
    const measured = signals(input.text)
    const ordered = [...rules].sort((a, b) => a.priority - b.priority)
    const matched = ordered.find((rule) => rule.conditions.every((c) => conditionMatches(c, input, measured)))
    return matched?.model ?? null
  }
}
