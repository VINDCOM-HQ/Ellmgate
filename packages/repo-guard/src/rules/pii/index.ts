import type { AnalyzedFile } from "../../analysis"
import type { GuardConfig } from "../../config"
import { extensionOf } from "../../language"
import type { Finding } from "../../types"
import { finding, type FileRule, type RuleContext } from "../rule"
import { cardHits, type TextHit } from "./cards"
import { emailHits, ipv4Hits, ipv6Hits, phoneHits, userPathHits } from "./contacts"
import { imageMetadataProblems, isImagePath } from "./image"
import { nationalIdHits } from "./national"

export type PiiOptions = { readonly phones: boolean; readonly addresses: boolean }

const ALL_CHECKS: PiiOptions = { phones: true, addresses: true }

export function piiTextHits(text: string, config: GuardConfig, options: PiiOptions = ALL_CHECKS): TextHit[] {
  const pii = config.pii
  const numeric = [
    ...(options.phones ? phoneHits(text) : []),
    ...(options.addresses ? [...ipv4Hits(text), ...ipv6Hits(text)] : []),
  ]
  return [
    ...cardHits(text, new Set(pii.testPans)),
    ...emailHits(text, pii),
    ...numeric,
    ...userPathHits(text, pii.safeUsers),
    ...nationalIdHits(text, new Set(pii.testIbans)),
  ].sort((left, right) => left.index - right.index)
}

function textFindings(file: AnalyzedFile, config: GuardConfig): Finding[] {
  const vector = extensionOf(file.path) === ".svg"
  const options = { phones: !vector, addresses: !vector && !file.isTest }
  return piiTextHits(file.text, config, options).map((hit) =>
    finding("pii", file, { line: file.lineOf(hit.index), message: hit.message, match: hit.value, redact: true }),
  )
}

function imageFindings(file: AnalyzedFile): Finding[] {
  return imageMetadataProblems(file.bytes).map((problem) =>
    finding("pii", file, {
      line: 0,
      message: `image metadata holds ${problem}; strip it before committing`,
      match: problem,
      redact: true,
    }),
  )
}

export const pii: FileRule = {
  id: "pii",
  communityOnly: false,
  needsText: false,
  check: (file: AnalyzedFile, context: RuleContext) => {
    if (file.truncated) return []
    if (isImagePath(extensionOf(file.path))) return imageFindings(file)
    return file.isText ? textFindings(file, context.config) : []
  },
}
