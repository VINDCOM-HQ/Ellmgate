import { SessionExport } from "@vindcom/platform-core/schemas/session-export"
import { InjectionScan } from "@vindcom/platform-core/security/injection-scan"
import { Jcs } from "@vindcom/platform-core/util/jcs"
import { ApiError } from "#lib/server/api-utils.ts"
import { addCounts, type ScanOutcome, type TextScanner } from "./dlp"
import { issuesValidationError, validationError } from "@vindcom/platform-core/http/api-error"

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/

export type PreparedBundle = {
  readonly bundle: SessionExport.Bundle
  readonly canonical: string
  readonly contentSha256: string
  readonly redactionCounts: Readonly<Record<string, number>>
  readonly injectionTypes: readonly string[]
}

export type IngestPolicy = Pick<SessionExport.Policy, "includeReasoning" | "toolOutput" | "secretHandling">

export function assertUploadMediaType(request: Request): void {
  const contentType = (request.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase()
  if (contentType !== SessionExport.MEDIA_TYPE) {
    throw new ApiError(415, `Content-Type must be ${SessionExport.MEDIA_TYPE}`)
  }
}

export function parseIdempotencyKey(request: Request): string | null {
  const raw = request.headers.get("idempotency-key")
  if (raw === null) return null
  if (!IDEMPOTENCY_KEY_PATTERN.test(raw)) {
    throw new ApiError(400, "The Idempotency-Key header is not valid", "invalid_idempotency_key")
  }
  return raw
}

function payloadTooLarge(maxBytes: number): ApiError {
  return new ApiError(413, "The bundle exceeds the maximum size", "bundle_too_large", {
    details: { limit: "bundleBytes", maximum: maxBytes },
  })
}

export async function readCappedBody(request: Request, maxBytes: number): Promise<string> {
  const declared = Number(request.headers.get("content-length") ?? "")
  if (Number.isFinite(declared) && declared > maxBytes) throw payloadTooLarge(maxBytes)
  if (!request.body) throw validationError("", "Request body is required")

  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw payloadTooLarge(maxBytes)
    }
    chunks.push(value)
  }

  const bytes = new Uint8Array(total)
  chunks.reduce((offset, chunk) => {
    bytes.set(chunk, offset)
    return offset + chunk.byteLength
  }, 0)
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    throw validationError("", "Bundle must be UTF-8 encoded")
  }
}

export function parseUploadText(text: string): SessionExport.UploadRequest {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw validationError("", "Bundle is not valid JSON")
  }
  if (SessionExport.jsonDepth(raw) > SessionExport.LIMITS.maxDepth) {
    throw validationError("", `Bundle nesting exceeds ${SessionExport.LIMITS.maxDepth} levels`)
  }
  const parsed = SessionExport.UploadRequest.safeParse(raw)
  if (!parsed.success) throw issuesValidationError(parsed.error)
  return parsed.data
}

function applyContentPolicy(bundle: SessionExport.Bundle, policy: IngestPolicy): SessionExport.Bundle {
  const messages = bundle.messages.map((message) => ({
    ...message,
    parts: message.parts
      .filter((part) => policy.includeReasoning || part.type !== "reasoning")
      .map((part) =>
        part.type === "tool" && policy.toolOutput === "none" ? { ...part, output: "", outputTruncated: true } : part,
      ),
  }))
  return { ...bundle, messages, stats: SessionExport.computeStats(messages, bundle.stats.durationMs) }
}

type ScanState = { counts: Record<string, number>; blockedBy: Set<string>; injection: InjectionScan.Result[] }

function scanField(state: ScanState, scanner: TextScanner, text: string, checkInjection: boolean): string {
  if (text.length === 0) return text
  const outcome: ScanOutcome = scanner(text)
  state.counts = addCounts(state.counts, outcome.counts)
  for (const reason of outcome.blockedBy) state.blockedBy.add(reason)
  if (checkInjection) state.injection.push(InjectionScan.detect(outcome.text))
  return outcome.text
}

function scanPart(state: ScanState, scanner: TextScanner, part: SessionExport.Part): SessionExport.Part {
  switch (part.type) {
    case "text":
    case "reasoning":
      return { ...part, text: scanField(state, scanner, part.text, true) }
    case "tool":
      return {
        ...part,
        input: scanField(state, scanner, part.input, false),
        output: scanField(state, scanner, part.output, true),
      }
    case "diff":
      return { ...part, patch: scanField(state, scanner, part.patch, false) }
    case "attachment_omitted":
      return part.filename === undefined ? part : { ...part, filename: scanField(state, scanner, part.filename, false) }
  }
}

function clampTitle(title: string): string {
  return title.length <= SessionExport.LIMITS.maxTitleChars ? title : title.slice(0, SessionExport.LIMITS.maxTitleChars)
}

export async function prepareBundle(
  input: SessionExport.Bundle,
  policy: IngestPolicy,
  scanner: TextScanner,
): Promise<PreparedBundle> {
  const filtered = applyContentPolicy(input, policy)
  const state: ScanState = { counts: {}, blockedBy: new Set(), injection: [] }
  const title = clampTitle(scanField(state, scanner, filtered.session.title, true))
  const messages = filtered.messages.map((message) => ({
    ...message,
    parts: message.parts.map((part) => scanPart(state, scanner, part)),
  }))

  if (state.blockedBy.size > 0) {
    throw new ApiError(
      422,
      `Bundle blocked by policy: sensitive content detected (${[...state.blockedBy].sort().join(", ")})`,
      "sensitive_content_blocked",
    )
  }

  const bundle = SessionExport.Bundle.parse({ ...filtered, session: { ...filtered.session, title }, messages })
  const { canonical, sha256 } = await Jcs.digest(bundle)
  return {
    bundle,
    canonical,
    contentSha256: sha256,
    redactionCounts: state.counts,
    injectionTypes: InjectionScan.merge(state.injection).types,
  }
}

export async function requestFingerprint(text: string): Promise<string> {
  return Jcs.sha256Hex(text)
}
