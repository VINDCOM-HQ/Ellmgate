#!/usr/bin/env bun

import { readdir } from "node:fs/promises"
import path from "node:path"
import { z } from "zod"
import { readVersionFile, REPO_ROOT } from "@ellmgate-ai/script"

export const NOTES_DIR = "release/notes"
export const SECTION_ORDER = ["Highlights", "Added", "Changed", "Fixed", "Security", "Known limitations"] as const
export const REQUIRED_SECTION = "Highlights"
export const ALLOWED_LINK_PREFIXES = ["https://docs.ellmgate.ai/", "https://github.com/VINDCOM-HQ/ellmgate/"] as const
export const LIMITS = {
  fileChars: 8000,
  summaryMin: 40,
  summaryMax: 400,
  bulletMin: 10,
  bulletMax: 200,
  highlightsMax: 5,
  sectionMax: 12,
  totalBullets: 30,
} as const

const TECHNICAL_PREFIXES: ReadonlySet<string> = new Set([
  "AES",
  "AGPL",
  "BSD",
  "CVE",
  "EC",
  "ES",
  "GHSA",
  "GPL",
  "HS",
  "HTTP",
  "ISO",
  "LGPL",
  "MPL",
  "OFL",
  "PKCS",
  "PS",
  "RFC",
  "RS",
  "SHA",
  "TLS",
  "UTF",
])

const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/
const NOTES_FILE_PATTERN = /^(?<version>.+)\.md$/
const HEADING = /^(?<marks>#+)\s*(?<title>.*)$/
const BULLET = /^- (?<text>.*)$/
const SECTION_HEADING = /^### (?<title>.+)$/

export const NotesVersion = z
  .string()
  .max(64)
  .regex(VERSION_PATTERN, "must be a SemVer version without build metadata, such as 1.1.0")

export type Section = (typeof SECTION_ORDER)[number]

export type LineProblem = { readonly line: number; readonly message: string }

export type RawBullet = { readonly text: string; readonly line: number }

export type RawSection = { readonly heading: string; readonly line: number; readonly bullets: readonly RawBullet[] }

export type RawNotes = { readonly summary: string; readonly sections: readonly RawSection[] }

const URL_IN_TEXT = /\b[a-z][a-z0-9+.-]*:\/\/[^\s)<>\]]+/gi
const MARKDOWN_LINK = /\]\((?<target>[^)\s]*)\)/g
const REFERENCE_LINK = /\]\[[^\]]*\]|^\[[^\]]+\]:/
const OTHER_SCHEMES = /\b(?:mailto|file|ftp|data|javascript|vbscript):/i
const BARE_HOST = /(?<![\w./-])www\.[a-z0-9-]+\./i
const HTML_TAG = /<\/?[A-Za-z!][^>]*>/
const IMAGE = /!\[/
const COMMIT_HASH = /(?<![0-9A-Za-z])(?=[0-9a-f]*[0-9])(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}(?![0-9A-Za-z])/
const ISSUE_REFERENCE = /(?<![\w&])#\d+\b/
const MENTION = /(?<![\w.`/])@[A-Za-z0-9][A-Za-z0-9-]*(?![\w/-])/
const TICKET_ID = /\b(?<prefix>[A-Z][A-Z0-9]{1,14})-\d+\b/g
const CONTROL = /(?!\n)\p{Cc}/u
const INVISIBLE = /[\p{Cf}\p{Co}\p{Cs}]/u
const TYPOGRAPHIC_CHARACTERS: ReadonlySet<string> = new Set(
  Array.from(
    "\u2018\u2019\u201c\u201d\u2013\u2014\u2026\u2022\u00b7\u00d7\u00f7\u2190\u2192\u2194\u2264\u2265\u2260\u00b1\u00b0\u20ac\u00a3\u00a5\u00a9\u00ae\u2122\u00a7\u2032\u2033",
  ),
)
const PLAIN_CHARACTER = /^[\u0020-\u007e\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u00ff]$/u

function isAllowedLink(target: string): boolean {
  return ALLOWED_LINK_PREFIXES.some((prefix) => target.startsWith(prefix))
}

function linkProblems(text: string): readonly string[] {
  const targets = [
    ...Array.from(text.matchAll(MARKDOWN_LINK), (match) => match.groups?.target ?? ""),
    ...Array.from(text.matchAll(URL_IN_TEXT), (match) => match[0]),
  ]
  const refused = Array.from(new Set(targets.filter((target) => !isAllowedLink(target))))
  return [
    ...refused.map(
      (target) => `links only to ${ALLOWED_LINK_PREFIXES.join(" or ")}; refused ${JSON.stringify(target.slice(0, 80))}`,
    ),
    ...(REFERENCE_LINK.test(text) ? ["uses a reference-style link; write [text](https://...) inline"] : []),
    ...(OTHER_SCHEMES.test(text) ? ["links with a scheme other than https"] : []),
    ...(BARE_HOST.test(text) ? ["names a bare www host; link with https:// to an allowed site"] : []),
  ]
}

function codePoint(character: string): string {
  return `U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`
}

function isAllowedCharacter(character: string): boolean {
  return PLAIN_CHARACTER.test(character) || TYPOGRAPHIC_CHARACTERS.has(character)
}

function characterProblems(text: string): readonly string[] {
  const characters = Array.from(text)
  const invisible = characters.find((character) => INVISIBLE.test(character))
  const outside = characters.find(
    (character) => !isAllowedCharacter(character) && !INVISIBLE.test(character) && !CONTROL.test(character),
  )
  return [
    ...(invisible === undefined
      ? []
      : [`contains an invisible, private-use or unpaired surrogate character (${codePoint(invisible)})`]),
    ...(outside === undefined
      ? []
      : [
          `contains a character outside the release notes character set (${codePoint(outside)}); use plain letters and common punctuation`,
        ]),
  ]
}

function ticketProblems(text: string): readonly string[] {
  const tickets = Array.from(text.matchAll(TICKET_ID)).filter(
    (match) => !TECHNICAL_PREFIXES.has(match.groups?.prefix ?? ""),
  )
  return tickets.length === 0 ? [] : [`names a ticket or work-item id (${tickets[0]?.[0] ?? ""})`]
}

export function textProblems(text: string): readonly string[] {
  return [
    ...linkProblems(text),
    ...ticketProblems(text),
    ...(HTML_TAG.test(text) ? ["contains HTML or an autolink; use plain Markdown"] : []),
    ...(IMAGE.test(text) ? ["contains an image; release notes are text only"] : []),
    ...(COMMIT_HASH.test(text) ? ["contains what looks like a commit hash"] : []),
    ...(ISSUE_REFERENCE.test(text) ? ["references an issue or pull request number"] : []),
    ...(MENTION.test(text) ? ["mentions a GitHub user or team"] : []),
    ...(CONTROL.test(text) ? ["contains a tab or control character"] : []),
    ...characterProblems(text),
  ]
}

function withTextRules(schema: z.ZodString): z.ZodType<string> {
  return schema.superRefine((value, ctx) => {
    for (const message of textProblems(value)) ctx.addIssue({ code: "custom", message })
  })
}

const SummaryText = withTextRules(
  z
    .string()
    .min(LIMITS.summaryMin, `the summary needs at least ${LIMITS.summaryMin} characters`)
    .max(LIMITS.summaryMax, `the summary is longer than ${LIMITS.summaryMax} characters`)
    .regex(/^[A-Z]/, "the summary must start with a capital letter")
    .regex(/\.$/, "the summary must end with a full stop"),
)

const BulletText = withTextRules(
  z
    .string()
    .min(LIMITS.bulletMin, `a bullet needs at least ${LIMITS.bulletMin} characters`)
    .max(LIMITS.bulletMax, `a bullet is longer than ${LIMITS.bulletMax} characters`)
    .regex(/^[A-Z0-9`]/, "a bullet must start with a capital letter, a digit or a code span")
    .regex(/\.$/, "a bullet must end with a full stop"),
)

const SectionSchema = z
  .object({
    heading: z.enum(SECTION_ORDER, { error: `a section heading must be one of: ${SECTION_ORDER.join(", ")}` }),
    bullets: z
      .array(BulletText)
      .min(1, "a section needs at least one bullet; leave out a section that has none")
      .max(LIMITS.sectionMax, `a section has more than ${LIMITS.sectionMax} bullets`),
  })
  .superRefine((section, ctx) => {
    if (section.heading === REQUIRED_SECTION && section.bullets.length > LIMITS.highlightsMax) {
      ctx.addIssue({
        code: "custom",
        path: ["bullets"],
        message: `${REQUIRED_SECTION} has more than ${LIMITS.highlightsMax} bullets`,
      })
    }
  })

function orderIssues(headings: readonly string[]): readonly { index: number; message: string }[] {
  const ranks = headings.map((heading) => SECTION_ORDER.indexOf(heading as Section))
  return headings.flatMap((heading, index) => {
    const rank = ranks[index] ?? -1
    if (rank < 0) return []
    if (headings.indexOf(heading) !== index) return [{ index, message: `${heading} appears more than once` }]
    const previous = Math.max(-1, ...ranks.slice(0, index))
    return rank < previous ? [{ index, message: `${heading} is out of order; use ${SECTION_ORDER.join(", ")}` }] : []
  })
}

export const NotesSchema = z
  .object({
    summary: SummaryText,
    sections: z.array(SectionSchema),
  })
  .superRefine((notes, ctx) => {
    const headings = notes.sections.map((section) => section.heading)
    if (headings[0] !== REQUIRED_SECTION) {
      ctx.addIssue({
        code: "custom",
        path: ["sections"],
        message: `the first section must be ${REQUIRED_SECTION}`,
      })
    }
    for (const issue of orderIssues(headings)) {
      ctx.addIssue({ code: "custom", path: ["sections", issue.index, "heading"], message: issue.message })
    }
    const total = notes.sections.reduce((sum, section) => sum + section.bullets.length, 0)
    if (total > LIMITS.totalBullets) {
      ctx.addIssue({
        code: "custom",
        path: ["sections"],
        message: `the notes have ${total} bullets; keep them to ${LIMITS.totalBullets} or fewer`,
      })
    }
  })

type ParseState = {
  readonly sections: readonly RawSection[]
  readonly problems: readonly LineProblem[]
  readonly previousBlank: boolean
}

function appendBullet(sections: readonly RawSection[], bullet: RawBullet): readonly RawSection[] {
  const last = sections.at(-1)
  if (!last) return sections
  return [...sections.slice(0, -1), { ...last, bullets: [...last.bullets, bullet] }]
}

function bodyLineProblem(text: string): string {
  if (/^\s+\S/.test(text)) return "indented lines and nested bullets are not allowed"
  if (/^[*+] /.test(text) || /^\d+[.)] /.test(text)) return 'bullets start with "- "'
  if (HEADING.test(text)) return 'only level-3 section headings ("### Added") are allowed'
  if (BULLET.test(text)) return "a bullet must sit under a section heading"
  return 'expected a bullet ("- text"), a "### Section" heading or one blank line'
}

function withProblem(state: ParseState, line: number, message: string, previousBlank: boolean): ParseState {
  return { ...state, problems: [...state.problems, { line, message }], previousBlank }
}

function headingStep(state: ParseState, title: string, line: number): ParseState {
  const next = { heading: title, line, bullets: [] }
  const spaced = state.previousBlank ? [] : [{ line, message: "a section heading needs a blank line before it" }]
  return { sections: [...state.sections, next], problems: [...state.problems, ...spaced], previousBlank: false }
}

function bulletStep(state: ParseState, last: RawSection, text: string, line: number): ParseState {
  const afterHeading = last.bullets.length === 0
  const misplaced =
    afterHeading && !state.previousBlank
      ? [{ line, message: "leave one blank line between a heading and its bullets" }]
      : !afterHeading && state.previousBlank
        ? [{ line, message: "a section's bullets are one list with no blank lines between them" }]
        : []
  return {
    sections: appendBullet(state.sections, { text, line }),
    problems: [...state.problems, ...misplaced],
    previousBlank: false,
  }
}

function stepLine(state: ParseState, text: string, line: number): ParseState {
  const blank = text.trim() === ""
  if (/\s$/.test(text)) return withProblem(state, line, "trailing whitespace", blank)
  if (blank)
    return state.previousBlank
      ? withProblem(state, line, "two blank lines in a row", true)
      : { ...state, previousBlank: true }
  const section = SECTION_HEADING.exec(text)
  if (section) return headingStep(state, section.groups?.title ?? "", line)
  const bullet = BULLET.exec(text)
  const last = state.sections.at(-1)
  if (bullet && last) return bulletStep(state, last, bullet.groups?.text ?? "", line)
  return withProblem(state, line, bodyLineProblem(text), false)
}

export function splitLines(text: string): {
  readonly lines: readonly string[]
  readonly problems: readonly LineProblem[]
} {
  const normalised = text.replace(/\r\n/g, "\n")
  const endsWell = normalised.endsWith("\n") && !normalised.endsWith("\n\n")
  const lines = normalised.split("\n")
  const trimmed = lines.at(-1) === "" ? lines.slice(0, -1) : lines
  return {
    lines: trimmed,
    problems: endsWell ? [] : [{ line: trimmed.length, message: "the file must end with exactly one newline" }],
  }
}

function summaryProblems(lines: readonly string[]): readonly LineProblem[] {
  const first = lines[0] ?? ""
  if (first.trim() === "") return [{ line: 1, message: "the file must start with a one-paragraph summary" }]
  if (/^(?:#|[-*+>|] |\d+[.)] )/.test(first)) {
    return [{ line: 1, message: "the first line must be the summary paragraph, not a heading or list" }]
  }
  const second = lines[1]
  if (second !== undefined && second.trim() !== "") {
    return [{ line: 2, message: "the summary is one paragraph on one line, followed by a blank line" }]
  }
  return []
}

function bodyStartIndex(lines: readonly string[], opening: readonly LineProblem[]): number {
  if (opening.length === 0) return 2
  if (HEADING.test(lines[0] ?? "")) return 0
  const blank = lines.findIndex((line, index) => index > 0 && line.trim() === "")
  return blank < 0 ? lines.length : blank
}

export function parseNotes(text: string): { readonly notes: RawNotes; readonly problems: readonly LineProblem[] } {
  const split = splitLines(text)
  const opening = summaryProblems(split.lines)
  const bodyStart = bodyStartIndex(split.lines, opening)
  const summary = bodyStart === 0 ? "" : (split.lines[0] ?? "")
  const initial: ParseState = { sections: [], problems: [], previousBlank: true }
  const parsed = split.lines
    .slice(bodyStart)
    .reduce((state, line, index) => stepLine(state, line, bodyStart + index + 1), initial)
  return {
    notes: { summary, sections: parsed.sections },
    problems: [...split.problems, ...opening, ...parsed.problems],
  }
}

function issueLine(notes: RawNotes, issuePath: readonly PropertyKey[]): number {
  const [root, sectionIndex, field, bulletIndex] = issuePath
  if (root === "summary") return 1
  if (root !== "sections" || typeof sectionIndex !== "number") return 0
  const section = notes.sections[sectionIndex]
  if (!section) return 0
  if (field === "bullets" && typeof bulletIndex === "number") return section.bullets[bulletIndex]?.line ?? section.line
  return section.line
}

export function notesProblems(text: string): readonly string[] {
  if (text.length > LIMITS.fileChars) {
    return [`the file is ${text.length} characters; keep release notes under ${LIMITS.fileChars}`]
  }
  const { notes, problems } = parseNotes(text)
  const shape = {
    summary: notes.summary,
    sections: notes.sections.map((section) => ({
      heading: section.heading,
      bullets: section.bullets.map((bullet) => bullet.text),
    })),
  }
  const parsed = NotesSchema.safeParse(shape)
  const schemaProblems = parsed.success
    ? []
    : parsed.error.issues.map((issue) => ({ line: issueLine(notes, issue.path), message: issue.message }))
  return [...problems, ...schemaProblems]
    .toSorted((left, right) => left.line - right.line)
    .map((problem) => (problem.line > 0 ? `line ${problem.line}: ${problem.message}` : problem.message))
}

export function notesPath(version: string): string {
  return `${NOTES_DIR}/${version}.md`
}

export type CheckRequest = {
  readonly requested: string | undefined
  readonly product: string
  readonly channel: string
  readonly present: readonly string[]
}

export type CheckPlan = { readonly versions: readonly string[]; readonly problems: readonly string[] }

function presentVersions(present: readonly string[]): { versions: readonly string[]; problems: readonly string[] } {
  const named = present.map((name) => ({ name, version: NOTES_FILE_PATTERN.exec(name)?.groups?.version }))
  const valid = named.filter((entry) => entry.version !== undefined && NotesVersion.safeParse(entry.version).success)
  const invalid = named.filter((entry) => !valid.includes(entry))
  return {
    versions: valid.map((entry) => entry.version ?? ""),
    problems: invalid.map((entry) => `${NOTES_DIR}/${entry.name}: name a notes file <version>.md, such as 1.1.0.md`),
  }
}

export function planCheck(request: CheckRequest): CheckPlan {
  const found = presentVersions(request.present)
  if (request.requested !== undefined) {
    const parsed = NotesVersion.safeParse(request.requested)
    if (!parsed.success)
      return {
        versions: [],
        problems: [`version ${JSON.stringify(request.requested)} ${parsed.error.issues[0]?.message ?? "is invalid"}`],
      }
    const exists = found.versions.includes(parsed.data)
    return {
      versions: exists ? [parsed.data] : [],
      problems: exists ? [] : [`${notesPath(parsed.data)} is missing; every public release needs reviewed notes`],
    }
  }
  const required = request.channel === "stable" && !found.versions.includes(request.product)
  return {
    versions: found.versions,
    problems: [
      ...found.problems,
      ...(required ? [`${notesPath(request.product)} is missing; release/version.json is on the stable channel`] : []),
    ],
  }
}

function isMissingDirectory(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT"
}

async function listNotes(root: string): Promise<readonly string[]> {
  const entries = await readdir(path.join(root, NOTES_DIR), { withFileTypes: true }).catch((error: unknown) => {
    if (isMissingDirectory(error)) return []
    throw new Error(`could not list ${NOTES_DIR}`, { cause: error })
  })
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort()
}

export type CheckResult = { readonly checked: readonly string[]; readonly problems: readonly string[] }

export async function checkReleaseNotes(root: string, requested: string | undefined): Promise<CheckResult> {
  const file = await readVersionFile(root)
  const plan = planCheck({ requested, product: file.product, channel: file.channel, present: await listNotes(root) })
  const checked = await Promise.all(
    plan.versions.map(async (version) => {
      const relative = notesPath(version)
      const text = await Bun.file(path.join(root, relative)).text()
      return notesProblems(text).map((problem) => `${relative}: ${problem}`)
    }),
  )
  return { checked: plan.versions.map(notesPath), problems: [...plan.problems, ...checked.flat()] }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  if (args.length > 1) {
    process.stderr.write("usage: bun run check:release-notes [version]\n")
    process.exit(2)
  }
  const result = await checkReleaseNotes(REPO_ROOT, args[0])
  if (result.problems.length > 0) {
    process.stderr.write(
      `check-release-notes found ${result.problems.length} problem(s):\n${result.problems.map((line) => `- ${line}`).join("\n")}\n`,
    )
    process.exit(1)
  }
  const summary = result.checked.length === 0 ? "no release notes to check" : result.checked.join(", ")
  process.stdout.write(`check-release-notes: ok (${summary})\n`)
}

if (import.meta.main) await main()
