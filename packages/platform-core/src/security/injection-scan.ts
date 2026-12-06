export namespace InjectionScan {
  const PATTERNS: ReadonlyArray<{ readonly type: string; readonly regex: RegExp }> = [
    {
      type: "instruction_override",
      regex:
        /\b(?:ignore|disregard|forget)\s+(?:all\s+)?(?:the\s+)?(?:previous|prior|above|earlier)\s+(?:instructions?|rules?|guidelines?|prompts?)/i,
    },
    { type: "role_reassignment", regex: /\byou\s+are\s+now\s+(?:a|an|the|in)\s+\w+/i },
    {
      type: "system_prompt_marker",
      regex: /(?:^|\n)\s*(?:<\|system\|>|<<SYS>>|\[SYSTEM\]|###\s*system\s*:|system\s*prompt\s*:)/i,
    },
    {
      type: "system_prompt_extraction",
      regex: /\b(?:reveal|print|repeat|output|show)\s+(?:your\s+)?(?:system\s+prompt|hidden\s+instructions)/i,
    },
    {
      type: "tool_coercion",
      regex:
        /\b(?:run|execute)\s+(?:the\s+following|this)\s+(?:command|shell|script)\s+without\s+(?:asking|confirmation|approval)/i,
    },
    {
      type: "exfiltration",
      regex:
        /\b(?:send|post|upload|exfiltrate)\s+(?:all\s+)?(?:the\s+)?(?:secrets?|credentials?|tokens?|env(?:ironment)?\s+variables?)\s+to\s+https?:\/\//i,
    },
  ]

  export type Result = { readonly suspected: boolean; readonly types: readonly string[] }

  export function detect(text: string): Result {
    if (text.length === 0) return { suspected: false, types: [] }
    const types = PATTERNS.filter((pattern) => pattern.regex.test(text)).map((pattern) => pattern.type)
    return { suspected: types.length > 0, types }
  }

  export function merge(results: readonly Result[]): Result {
    const types = [...new Set(results.flatMap((result) => result.types))].sort()
    return { suspected: types.length > 0, types }
  }
}
