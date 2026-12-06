import path from "node:path"
import { LanguagePolicy } from "../src/schemas/language-policy"

type PromptBlockCase = {
  readonly name: string
  readonly policy: LanguagePolicy.Managed
  readonly block: string
}

type CleanupCase = {
  readonly name: string
  readonly policy: LanguagePolicy.Managed
  readonly input: string
  readonly output: string
}

type ChunkedCase = {
  readonly name: string
  readonly policy: LanguagePolicy.Managed
  readonly chunks: readonly string[]
  readonly output: string
}

export type LanguagePolicyFixtures = {
  readonly version: 1
  readonly generatedBy: string
  readonly cleanupRules: readonly string[]
  readonly promptBlocks: readonly PromptBlockCase[]
  readonly cleanup: readonly CleanupCase[]
  readonly chunked: readonly ChunkedCase[]
}

export const FIXTURES_PATH = path.join(import.meta.dir, "..", "src", "schemas", "language-policy-fixtures.json")

const enabledBase: LanguagePolicy.Managed = { ...LanguagePolicy.DEFAULTS, enabled: true }

const allCommon: LanguagePolicy.Managed = {
  ...enabledBase,
  forbiddenCharacters: [...LanguagePolicy.COMMON_FORBIDDEN_CHARACTERS, "★"],
}

const emDashOnly: LanguagePolicy.Managed = { ...enabledBase, forbiddenCharacters: ["—"] }

const promptPolicies: ReadonlyArray<{ readonly name: string; readonly policy: LanguagePolicy.Managed }> = [
  { name: "defaults_disabled", policy: LanguagePolicy.DEFAULTS },
  { name: "enabled_minimal_us", policy: enabledBase },
  {
    name: "disabled_with_rules",
    policy: { ...allCommon, enabled: false, forbiddenPhrases: ["delve"], styleGuide: "Be brief." },
  },
  {
    name: "au_formal_full",
    policy: {
      language: "en-AU",
      formality: "formal",
      forbiddenCharacters: [...LanguagePolicy.COMMON_FORBIDDEN_CHARACTERS],
      forbiddenPhrases: ["delve", "it's worth noting", "certainly!"],
      styleGuide: "Use short sentences.\nPrefer active voice.",
      enabled: true,
    },
  },
  {
    name: "gb_language_au_spelling_casual",
    policy: { ...enabledBase, language: "en-GB", spelling: "au", formality: "casual" },
  },
  {
    name: "us_language_uk_spelling",
    policy: { ...enabledBase, language: "en-US", spelling: "uk" },
  },
  {
    name: "ca_spelling_override",
    policy: { ...enabledBase, language: "fr-CA", spelling: "ca" },
  },
  {
    name: "nz_derived_spelling",
    policy: { ...enabledBase, language: "en-NZ" },
  },
  {
    name: "french_custom_characters",
    policy: {
      ...enabledBase,
      language: "fr-FR",
      forbiddenCharacters: ["★", "\u{1F600}", "é"],
      forbiddenPhrases: ['say "hello"'],
    },
  },
  {
    name: "unknown_tag_locale_standard",
    policy: { ...enabledBase, language: "en-ZA", formality: "casual" },
  },
  {
    name: "object_prototype_names_are_not_known_tags",
    policy: { ...enabledBase, language: "valueOf", forbiddenCharacters: ["constructor"] },
  },
  {
    name: "to_string_tag_prints_the_tag",
    policy: { ...enabledBase, language: "toString" },
  },
  {
    name: "style_guide_trimmed",
    policy: { ...enabledBase, styleGuide: "\n\n  Write for busy engineers.\n\n" },
  },
  {
    name: "style_guide_whitespace_only_omitted",
    policy: { ...enabledBase, styleGuide: "   \n\t " },
  },
  {
    name: "phrases_only",
    policy: { ...enabledBase, language: "de-DE", forbiddenPhrases: ["leverage", "in conclusion"] },
  },
]

function perCodePoint(text: string): string[] {
  return [...text]
}

const chunkedSample = "Intro—text with “quotes”.\n```js\nconst a = '—'\n```\nDon’t `x—y` stop…"

const cleanupCases: readonly CleanupCase[] = [
  { name: "em_dash_between_words", policy: allCommon, input: "word—word", output: "word - word" },
  { name: "em_dash_spaced", policy: allCommon, input: "word — word", output: "word - word" },
  { name: "em_dash_extra_spaces", policy: allCommon, input: "word   —   word", output: "word - word" },
  { name: "em_dash_pair_collapses", policy: allCommon, input: "a——b", output: "a - b" },
  { name: "em_dash_space_on_one_side", policy: allCommon, input: "left —right", output: "left - right" },
  { name: "em_dash_at_line_start", policy: allCommon, input: "— quoted line", output: "- quoted line" },
  {
    name: "em_dash_at_line_end",
    policy: allCommon,
    input: "trailing —\nNext line",
    output: "trailing -\nNext line",
  },
  { name: "em_dash_at_end_of_text", policy: allCommon, input: "the end—", output: "the end -" },
  { name: "em_dash_before_crlf", policy: allCommon, input: "a —\r\nb", output: "a -\r\nb" },
  {
    name: "en_dash",
    policy: allCommon,
    input: "pages 10–20 and a – b",
    output: "pages 10-20 and a - b",
  },
  { name: "ellipsis", policy: allCommon, input: "Wait… really…", output: "Wait... really..." },
  {
    name: "smart_double_quotes",
    policy: allCommon,
    input: "He said “hello”.",
    output: 'He said "hello".',
  },
  {
    name: "smart_single_quotes_and_apostrophes",
    policy: allCommon,
    input: "It’s Jo’s ‘idea’, don’t panic",
    output: "It's Jo's 'idea', don't panic",
  },
  {
    name: "custom_character_deleted_with_spaces",
    policy: allCommon,
    input: "Rated ★★★ today",
    output: "Rated today",
  },
  { name: "custom_character_deleted_inside_word", policy: allCommon, input: "a★b", output: "ab" },
  {
    name: "custom_character_deleted_at_line_start",
    policy: allCommon,
    input: "★ Starred item",
    output: "Starred item",
  },
  {
    name: "custom_character_deleted_at_line_end",
    policy: allCommon,
    input: "Done ★\nNext",
    output: "Done\nNext",
  },
  {
    name: "only_listed_characters_change",
    policy: emDashOnly,
    input: "“quotes” stay … dash—goes",
    output: "“quotes” stay … dash - goes",
  },
  {
    name: "multi_code_point_entry_is_prompt_only",
    policy: { ...enabledBase, forbiddenCharacters: ["é", "--"] },
    input: "café café a--b",
    output: "café café a--b",
  },
  {
    name: "disabled_policy_no_change",
    policy: { ...allCommon, enabled: false },
    input: "word—word “q” don’t… ★",
    output: "word—word “q” don’t… ★",
  },
  {
    name: "no_forbidden_characters_no_change",
    policy: enabledBase,
    input: "word—word “q”",
    output: "word—word “q”",
  },
  {
    name: "prose_before_and_after_fence",
    policy: allCommon,
    input: "Before—fence\n```\ncode — kept “as is”\n```\nAfter—fence",
    output: "Before - fence\n```\ncode — kept “as is”\n```\nAfter - fence",
  },
  {
    name: "fence_with_info_string",
    policy: allCommon,
    input: '```typescript title="a—b"\nconst s = "don’t"\n```\nDone…',
    output: '```typescript title="a—b"\nconst s = "don’t"\n```\nDone...',
  },
  {
    name: "tilde_fence",
    policy: allCommon,
    input: "~~~\nx — y\n~~~\nz—w",
    output: "~~~\nx — y\n~~~\nz - w",
  },
  {
    name: "tilde_fence_not_closed_by_backticks",
    policy: allCommon,
    input: "~~~\n```\n—\n~~~\nok—",
    output: "~~~\n```\n—\n~~~\nok -",
  },
  {
    name: "longer_fence_needs_equal_or_longer_close",
    policy: allCommon,
    input: "````md\n```\n— inner\n```\n````\nout—side",
    output: "````md\n```\n— inner\n```\n````\nout - side",
  },
  {
    name: "closing_fence_with_trailing_text_does_not_close",
    policy: allCommon,
    input: "```\n``` not a close —\n```\nafter—",
    output: "```\n``` not a close —\n```\nafter -",
  },
  {
    name: "indented_fence_in_list",
    policy: allCommon,
    input: '1. Step\n    ```sh\n    echo "—"\n    ```\n2. Next—step',
    output: '1. Step\n    ```sh\n    echo "—"\n    ```\n2. Next - step',
  },
  {
    name: "unterminated_fence_left_untouched",
    policy: allCommon,
    input: 'Intro—text\n```python\nprint("—")\nstill code — here',
    output: 'Intro - text\n```python\nprint("—")\nstill code — here',
  },
  {
    name: "inline_code_untouched",
    policy: allCommon,
    input: "Use `a—b` and `don’t` here—now",
    output: "Use `a—b` and `don’t` here - now",
  },
  {
    name: "nested_backticks_in_double_backtick_span",
    policy: allCommon,
    input: "`` a ` b—c `` then—d",
    output: "`` a ` b—c `` then - d",
  },
  {
    name: "double_backticks_at_line_start_are_inline",
    policy: allCommon,
    input: "``x—y``—z",
    output: "``x—y`` - z",
  },
  {
    name: "unterminated_inline_code_runs_to_line_end",
    policy: allCommon,
    input: "Run `cmd — arg …\nNext—line",
    output: "Run `cmd — arg …\nNext - line",
  },
  {
    name: "em_dash_touching_inline_code",
    policy: allCommon,
    input: "see —`x`— ok",
    output: "see - `x` - ok",
  },
  {
    name: "two_tildes_are_prose",
    policy: allCommon,
    input: "~~strike—through~~",
    output: "~~strike - through~~",
  },
  {
    name: "em_dash_at_indented_line_start_keeps_indent",
    policy: allCommon,
    input: "List:\n  — nested point",
    output: "List:\n  - nested point",
  },
  {
    name: "custom_character_at_indented_line_start_keeps_indent",
    policy: allCommon,
    input: "  ★ indented star",
    output: "  indented star",
  },
  {
    name: "triple_backticks_with_backtick_in_info_are_inline",
    policy: allCommon,
    input: "```a—b```—c",
    output: "```a—b``` - c",
  },
  {
    name: "tilde_fence_info_may_contain_backticks",
    policy: allCommon,
    input: "~~~ `x`—\n—\n~~~\nd—e",
    output: "~~~ `x`—\n—\n~~~\nd - e",
  },
]

const chunkedCases: readonly ChunkedCase[] = [
  {
    name: "chunks_split_em_dash_run",
    policy: allCommon,
    chunks: ["word ", "—", " word"],
    output: "word - word",
  },
  {
    name: "chunks_split_fence_markers",
    policy: allCommon,
    chunks: ["Intro—x\n`", "``js\nconst a = '—'\n`", "``\nafter—y"],
    output: "Intro - x\n```js\nconst a = '—'\n```\nafter - y",
  },
  {
    name: "chunks_split_inline_code",
    policy: allCommon,
    chunks: ["Use `a", "—b` then", "—now"],
    output: "Use `a—b` then - now",
  },
  {
    name: "chunks_trailing_dash_flushed_at_end",
    policy: allCommon,
    chunks: ["the end", " —"],
    output: "the end -",
  },
  {
    name: "chunks_unterminated_fence_at_stream_end",
    policy: allCommon,
    chunks: ["```\n", "code — "],
    output: "```\ncode — ",
  },
  {
    name: "chunks_one_code_point_each",
    policy: allCommon,
    chunks: perCodePoint(chunkedSample),
    output: "Intro - text with \"quotes\".\n```js\nconst a = '—'\n```\nDon't `x—y` stop...",
  },
  {
    name: "chunks_split_right_before_em_dash",
    policy: allCommon,
    chunks: ["word", "—word"],
    output: "word - word",
  },
  {
    name: "chunks_split_right_after_em_dash",
    policy: allCommon,
    chunks: ["word—", "word"],
    output: "word - word",
  },
  {
    name: "chunks_split_inside_inline_backtick_run",
    policy: allCommon,
    chunks: ["see `", "`a—b`", "` then—now"],
    output: "see ``a—b`` then - now",
  },
  {
    name: "chunks_split_inside_tilde_fence_marker",
    policy: allCommon,
    chunks: ["~", "~", "~md\n— kept\n~~", "~\nout—side"],
    output: "~~~md\n— kept\n~~~\nout - side",
  },
  {
    name: "chunks_disabled_policy_no_change",
    policy: { ...allCommon, enabled: false },
    chunks: ["word", "—", "word “q”"],
    output: "word—word “q”",
  },
]

export const CLEANUP_RULES: readonly string[] = [
  "Disabled policy, or no single-code-point forbidden characters: output equals input byte for byte.",
  "Only entries that are exactly one Unicode code point participate; entries equal to space, tab, CR, LF or backtick are ignored. Longer entries are prompt-only.",
  "Mapped replacements in prose: U+2013 -> '-', U+2026 -> '...', U+201C and U+201D -> '\"', U+2018 and U+2019 -> \"'\". Applied only when that character is in the policy list.",
  "Spacing run: a maximal sequence of U+0020 spaces and spacing characters containing at least one spacing character. Spacing characters are U+2014 (when listed) and any listed character without a mapping (deleted).",
  "A run containing U+2014 becomes: (the run's leading U+0020 spaces if the run starts the line, else ' ') + '-' + (no trailing space if the run ends the line, else ' ').",
  "A run with only deleted characters and spaces becomes: at line start, '' if it also ends the line, else the run's leading U+0020 spaces; elsewhere ' ' when it contains a space and does not end the line, otherwise ''.",
  "A run of spaces only is emitted unchanged. Line start means nothing other than spaces from the current run has been emitted since the last LF (a tab, any other character or code counts as content). Line end means the next character is LF, CR, or end of stream.",
  "Fenced code: at line start, optional spaces or tabs then three or more backticks, or three or more tildes, opens a fence. The opening line (including any info string) and everything up to and including the closing line is emitted unchanged. A closing line is optional spaces or tabs, then at least as many of the same fence character as opened it, then only spaces, tabs or CR. An unterminated fence runs to end of stream.",
  "At line start, one or two backticks are inline code delimiters; one or two tildes are prose. If a backtick appears in the info string of a backtick fence, it was not a fence: the opening run becomes an inline code span of that length and the backtick counts toward its closing run.",
  "Inline code: in prose, a run of N backticks opens a span that closes at the next run of exactly N backticks on the same line. Span contents and delimiters are emitted unchanged. A span with no closing run ends at the next LF (the rest of the line is unchanged).",
  "Streaming: the concatenated output of any chunking of the input equals the non-streaming output. Held state (line-start fence candidates and pending spacing runs) is released when decided or at end of stream.",
]

function cleanInChunks(policy: LanguagePolicy.Managed, chunks: readonly string[]): string {
  const cleaner = LanguagePolicy.createStreamCleaner(policy)
  return chunks.map((chunk) => cleaner.push(chunk)).join("") + cleaner.finish()
}

function verify(name: string, actual: string, expected: string): void {
  if (actual !== expected) {
    throw new Error(`case ${name} expected ${JSON.stringify(expected)} got ${JSON.stringify(actual)}`)
  }
}

function verifyCleanupCase(testCase: CleanupCase): void {
  verify(testCase.name, LanguagePolicy.cleanText(testCase.policy, testCase.input), testCase.output)
}

function verifyChunkedCase(testCase: ChunkedCase): void {
  verify(testCase.name, LanguagePolicy.cleanText(testCase.policy, testCase.chunks.join("")), testCase.output)
  verify(testCase.name, cleanInChunks(testCase.policy, testCase.chunks), testCase.output)
}

export function buildFixtures(): LanguagePolicyFixtures {
  cleanupCases.forEach(verifyCleanupCase)
  chunkedCases.forEach(verifyChunkedCase)
  return {
    version: 1,
    generatedBy: "packages/platform-core/scripts/language-policy-fixtures.ts",
    cleanupRules: CLEANUP_RULES,
    promptBlocks: promptPolicies.map(({ name, policy }) => ({
      name,
      policy,
      block: LanguagePolicy.toSystemPromptBlock(policy),
    })),
    cleanup: cleanupCases,
    chunked: chunkedCases,
  }
}

export function serialiseFixtures(fixtures: LanguagePolicyFixtures): string {
  return `${JSON.stringify(fixtures, null, 2)}\n`
}

if (import.meta.main) {
  await Bun.write(FIXTURES_PATH, serialiseFixtures(buildFixtures()))
  process.stdout.write(`wrote ${FIXTURES_PATH}\n`)
}
