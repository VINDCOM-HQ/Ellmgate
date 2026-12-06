import { existsSync, readFileSync } from "node:fs"
import { z } from "zod"
import type { PolicyFinding } from "./secret-policy"

const SourceLocation = z.object({
  file: z.string().min(1).max(4096),
  line: z.number().int().nonnegative().optional(),
  commit: z.string().max(100).optional(),
})

const TruffleHogResult = z.object({
  DetectorName: z.string().min(1).max(200),
  Verified: z.boolean(),
  SourceMetadata: z
    .object({
      Data: z.object({ Git: SourceLocation.nullish(), Filesystem: SourceLocation.nullish() }).nullish(),
    })
    .nullish(),
})

export const UNKNOWN_LOCATION = "<no file reported>"

export class TruffleHogReportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "TruffleHogReportError"
  }
}

function relativeFile(file: string, stripPrefix: string | null): string {
  const normalised = file.replaceAll("\\", "/")
  if (stripPrefix === null) return normalised.replace(/^\.\//, "")
  const prefix = `${stripPrefix.replace(/\/+$/, "")}/`
  if (!normalised.startsWith(prefix)) {
    throw new TruffleHogReportError(`a TruffleHog result names a file outside ${stripPrefix}; the guard fails closed`)
  }
  return normalised.slice(prefix.length)
}

function parseLine(text: string, index: number): z.infer<typeof TruffleHogResult> {
  const where = `line ${index + 1} of the TruffleHog report`
  const parsed = (() => {
    try {
      return { ok: true as const, value: JSON.parse(text) as unknown }
    } catch {
      return { ok: false as const }
    }
  })()
  if (!parsed.ok) throw new TruffleHogReportError(`${where} is not JSON; the guard fails closed`)
  const result = TruffleHogResult.safeParse(parsed.value)
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map((issue) => issue.path.join(".") || "(root)"))].join(", ")
    throw new TruffleHogReportError(`${where} is not a TruffleHog result (${fields}); the guard fails closed`)
  }
  return result.data
}

export function parseTruffleHogReport(text: string, stripPrefix: string | null): PolicyFinding[] {
  return text.split(/\r?\n/).flatMap((raw, index) => {
    const trimmed = raw.trim()
    if (trimmed.length === 0) return []
    const result = parseLine(trimmed, index)
    const data = result.SourceMetadata?.Data
    const source = data?.Git ?? data?.Filesystem ?? undefined
    return [
      {
        scanner: "trufflehog" as const,
        detector: result.DetectorName,
        file: source === undefined ? UNKNOWN_LOCATION : relativeFile(source.file, stripPrefix),
        line: source?.line ?? null,
        verified: result.Verified,
        commit: source?.commit ?? null,
      },
    ]
  })
}

export function readTruffleHogReport(path: string, stripPrefix: string | null): PolicyFinding[] {
  if (!existsSync(path)) throw new TruffleHogReportError(`the TruffleHog report ${path} does not exist`)
  return parseTruffleHogReport(readFileSync(path, "utf8"), stripPrefix)
}
