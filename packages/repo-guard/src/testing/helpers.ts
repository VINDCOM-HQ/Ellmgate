import { resolve } from "node:path"
import { analyze, type AnalyzedFile } from "../analysis"
import { loadConfig, type GuardConfig } from "../config"
import { FILE_RULES } from "../rules"
import type { RuleContext } from "../rules/rule"
import type { FileRuleId, Finding, ScanFile } from "../types"

export const REPO_ROOT = resolve(import.meta.dir, "../../../..")

const sharedConfig = loadConfig(REPO_ROOT)

export function testConfig(): GuardConfig {
  return sharedConfig
}

export function scanFile(path: string, content: string | Uint8Array, overrides: Partial<ScanFile> = {}): ScanFile {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content
  return {
    path,
    bytes,
    size: bytes.length,
    truncated: false,
    status: "added",
    addedLines: null,
    community: true,
    ...overrides,
  }
}

export function analyzed(path: string, content: string | Uint8Array, overrides: Partial<ScanFile> = {}): AnalyzedFile {
  return analyze(scanFile(path, content, overrides), sharedConfig)
}

export function ruleContext(overrides: Partial<RuleContext> = {}): RuleContext {
  return { config: sharedConfig, editions: null, denylist: null, ...overrides }
}

export function runRule(
  id: FileRuleId,
  path: string,
  content: string | Uint8Array,
  context: RuleContext = ruleContext(),
): readonly Finding[] {
  return FILE_RULES[id].check(analyzed(path, content), context)
}

export function lines(findings: readonly Finding[]): number[] {
  return findings.map((found) => found.line)
}

export function joinParts(...parts: readonly string[]): string {
  return parts.join("")
}
