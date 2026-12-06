import { requestErrorCode, requestErrorMessage } from "@ellmgate-ai/util/request-error"

const GONE_FOR_GOOD: ReadonlySet<string> = new Set(["invalid_id", "not_found"])

export type TranscriptFailure = Readonly<{
  id: string
  reason: string
  permanent: boolean
}>

export function transcriptFailure(id: string, error: unknown, fallback: string): TranscriptFailure {
  const code = requestErrorCode(error)
  return {
    id,
    reason: requestErrorMessage(error, fallback),
    permanent: code !== undefined && GONE_FOR_GOOD.has(code),
  }
}
