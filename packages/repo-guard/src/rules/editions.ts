import type { AnalyzedFile } from "../analysis"
import { enterpriseNpmNames, type Editions } from "../../../../scripts/community/editions"
import {
  buildPatterns,
  COMMUNITY_SCAN_ALLOWLIST,
  dockerfileFindings,
  isScannable,
  scanText,
} from "../../../../scripts/community/static-scan"
import { stripManifest } from "../../../../scripts/community/tree"
import { baseName } from "../language"
import type { Finding } from "../types"
import { finding, type FileRule, type RuleContext } from "./rule"

const PRIVATE_TREE_REFERENCE = /(?:^|[^\w.-])priv\//

export type EditionView = {
  readonly editions: Editions
  readonly patterns: ReturnType<typeof buildPatterns>
}

export function editionView(editions: Editions): EditionView {
  return { editions, patterns: buildPatterns(editions) }
}

function normalisedLine(line: string): string {
  return line.trim().replace(/,$/, "")
}

function exportedManifestLines(text: string, editions: Editions): ReadonlySet<string> | null {
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null
    const stripped = stripManifest(
      Object.fromEntries(Object.entries(parsed)),
      new Set(enterpriseNpmNames(editions)),
      editions.excludePaths,
    )
    return new Set(JSON.stringify(stripped, null, 2).split(/\r?\n/).map(normalisedLine))
  } catch {
    return null
  }
}

function survivesExport(file: AnalyzedFile, editions: Editions): (line: number) => boolean {
  if (baseName(file.path) !== "package.json") return () => true
  const kept = exportedManifestLines(file.text, editions)
  if (kept === null) return () => true
  return (line) => kept.has(normalisedLine(file.lines()[line - 1] ?? ""))
}

function boundaryFindings(file: AnalyzedFile, view: EditionView): Finding[] {
  if (!isScannable(file.path)) return []
  const exported = survivesExport(file, view.editions)
  const scanned = [
    ...scanText(file.path, file.text, view.patterns, COMMUNITY_SCAN_ALLOWLIST),
    ...dockerfileFindings(file.path, file.text, view.editions, COMMUNITY_SCAN_ALLOWLIST),
  ].filter((hit) => exported(hit.line))
  return scanned.map((hit) =>
    finding("editions", file, {
      line: hit.line,
      message: `Community file references Enterprise ${hit.kind} ${hit.match}; reach Enterprise code only through a seam`,
      match: hit.match,
    }),
  )
}

function privateTreeFindings(file: AnalyzedFile): Finding[] {
  return file.lines().flatMap((line, index) =>
    PRIVATE_TREE_REFERENCE.test(line)
      ? [
          finding("editions", file, {
            line: index + 1,
            message: "Community file names the private internal tree; public files must never reference it",
            match: line.trim(),
          }),
        ]
      : [],
  )
}

export const editionsRule: FileRule = {
  id: "editions",
  communityOnly: true,
  needsText: true,
  check: (file: AnalyzedFile, context: RuleContext) => {
    const editions = context.editions
    return [...(editions ? boundaryFindings(file, editions) : []), ...privateTreeFindings(file)]
  },
}
