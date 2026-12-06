import { eq } from "drizzle-orm"
import { db } from "#db"
import { securityConfigTable } from "#schema"
import { SecretScan } from "@vindcom/platform-core/security/secret-scan"
import { loadEnterpriseScanners } from "#lib/server/enterprise-loader.ts"

export type SecretHandling = "redact" | "block"

export type ScanOutcome = {
  readonly text: string
  readonly counts: Readonly<Record<string, number>>
  readonly blockedBy: readonly string[]
}

export type TextScanner = (text: string) => ScanOutcome

type CustomPattern = { readonly regex: RegExp; readonly action: "audit" | "redact" | "block" }

export function addCounts(
  left: Readonly<Record<string, number>>,
  right: Readonly<Record<string, number>>,
): Record<string, number> {
  return Object.entries(right).reduce<Record<string, number>>(
    (merged, [key, value]) => ({ ...merged, [key]: (merged[key] ?? 0) + value }),
    { ...left },
  )
}

export function communitySecretScanner(handling: SecretHandling): TextScanner {
  return (text) => {
    const result = SecretScan.redact(text)
    const found = Object.keys(result.counts).length > 0
    if (!found) return { text, counts: {}, blockedBy: [] }
    return {
      text: handling === "redact" ? result.text : text,
      counts: result.counts,
      blockedBy: handling === "block" ? ["secrets"] : [],
    }
  }
}

async function loadCustomPatterns(tenantId: string): Promise<CustomPattern[]> {
  try {
    const [row] = await db()
      .select({ customPatterns: securityConfigTable.customPatterns })
      .from(securityConfigTable)
      .where(eq(securityConfigTable.tenantId, tenantId))
      .limit(1)
    return (row?.customPatterns ?? []).flatMap((pattern) => {
      try {
        return [{ regex: new RegExp(pattern.regex, "g"), action: pattern.action }]
      } catch {
        return []
      }
    })
  } catch {
    return []
  }
}

function applyCustomPattern(text: string, pattern: CustomPattern): { text: string; hits: number } {
  const hits = [...text.matchAll(pattern.regex)].length
  if (hits === 0 || pattern.action !== "redact") return { text, hits }
  return { text: text.replace(pattern.regex, "[REDACTED:custom_pattern]"), hits }
}

export async function loadEnterpriseScanner(tenantId: string, handling: SecretHandling): Promise<TextScanner | null> {
  let suite: Awaited<ReturnType<typeof loadEnterpriseScanners>>
  try {
    suite = await loadEnterpriseScanners()
  } catch {
    return null
  }
  const customPatterns = await loadCustomPatterns(tenantId)
  const { PiiDetector, PciDetector, RedactionScanner } = suite

  return (input) => {
    let text = input
    let counts: Record<string, number> = {}
    const blockedBy: string[] = []

    const secrets = RedactionScanner?.redact(SecretScan.redact(text).text)
    if (secrets && Object.keys(secrets.counts).length > 0) {
      counts = addCounts(counts, secrets.counts)
      if (handling === "block") blockedBy.push("secrets")
      else text = secrets.text
    }

    const pii = PiiDetector.scan(text)
    if (pii.found) {
      counts = addCounts(counts, { pii: pii.matches.length })
      if (handling === "block") blockedBy.push("pii")
      else text = PiiDetector.redact(text)
    }
    const pci = PciDetector.scan(text)
    if (pci.found) {
      counts = addCounts(counts, { pci: pci.matches.length })
      if (handling === "block") blockedBy.push("pci")
      else text = PciDetector.redact(text)
    }
    for (const pattern of customPatterns) {
      const applied = applyCustomPattern(text, pattern)
      if (applied.hits === 0) continue
      counts = addCounts(counts, { custom_pattern: applied.hits })
      if (pattern.action === "block") blockedBy.push("custom_pattern")
      text = applied.text
    }
    return { text, counts, blockedBy }
  }
}

export function composeScanners(scanners: readonly TextScanner[]): TextScanner {
  return (input) =>
    scanners.reduce<ScanOutcome>(
      (state, scanner) => {
        const next = scanner(state.text)
        return {
          text: next.text,
          counts: addCounts(state.counts, next.counts),
          blockedBy: [...new Set([...state.blockedBy, ...next.blockedBy])],
        }
      },
      { text: input, counts: {}, blockedBy: [] },
    )
}
