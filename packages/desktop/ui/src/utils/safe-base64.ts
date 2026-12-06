import { fromBase64Url } from "@ellmgate-ai/util/base64url"

export function tryDecodeBase64(encoded: string | undefined): string | undefined {
  if (encoded === undefined) return undefined
  try {
    return fromBase64Url(encoded)
  } catch {
    return undefined
  }
}
