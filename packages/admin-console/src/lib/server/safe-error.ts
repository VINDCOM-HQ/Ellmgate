import { z } from "zod"
import { SecretScan } from "@vindcom/platform-core/security/secret-scan"
import { enterpriseScannersLoaded, getLoadedEnterpriseScanners } from "./enterprise-loader"
import {
  ERROR_CODE,
  ERROR_NAME,
  IDENTIFIER,
  MAX_CAUSE_DEPTH,
  MAX_FIELDS,
  MAX_FRAME_CHARS,
  MAX_MESSAGE_CHARS,
  MAX_STACK_FRAMES,
  describeErrorRecord,
  safeErrorLogFields as coreSafeErrorLogFields,
  sanitizeErrorText as coreSanitizeErrorText,
  sanitizeLogContext,
  type ErrorDescriber,
  type LogSafetyOptions,
  type TextRedactor,
} from "../../../scripts/log-safety"

export { summarizeStatement } from "../../../scripts/log-safety"

export const SafeErrorRecordSchema = z
  .object({
    name: z.string().regex(ERROR_NAME),
    code: z.string().regex(ERROR_CODE).optional(),
    message: z.string().max(MAX_MESSAGE_CHARS).optional(),
    dbOperation: z.string().regex(IDENTIFIER).optional(),
    dbRelation: z.string().regex(IDENTIFIER).optional(),
    dbConstraint: z.string().regex(IDENTIFIER).optional(),
    dbTable: z.string().regex(IDENTIFIER).optional(),
    dbColumn: z.string().regex(IDENTIFIER).optional(),
    causes: z.array(z.string().regex(ERROR_NAME)).max(MAX_CAUSE_DEPTH).optional(),
    fields: z
      .record(z.string().regex(IDENTIFIER), z.union([z.string().max(32), z.number(), z.boolean()]))
      .refine((fields) => Object.keys(fields).length <= MAX_FIELDS)
      .optional(),
    stack: z.array(z.string().max(MAX_FRAME_CHARS)).max(MAX_STACK_FRAMES).optional(),
  })
  .strict()

export type SafeErrorRecord = z.infer<typeof SafeErrorRecordSchema>

export interface SafeErrorOptions {
  readonly includeStack: boolean
}

const UNSERIALIZABLE_RECORD: SafeErrorRecord = { name: "UnserializableError" }

function enterpriseRedact(text: string): string {
  if (!enterpriseScannersLoaded()) return text
  const scanner = getLoadedEnterpriseScanners().RedactionScanner
  return scanner ? scanner.redact(text).text : text
}

const secretScanRedact: TextRedactor = (text) => enterpriseRedact(SecretScan.redact(text).text)

export function defaultSafeErrorOptions(): SafeErrorOptions {
  return { includeStack: process.env.NODE_ENV === "development" }
}

function coreOptions(options: SafeErrorOptions): LogSafetyOptions {
  return { includeStack: options.includeStack, redact: secretScanRedact }
}

export function describeError(error: unknown, options: SafeErrorOptions = defaultSafeErrorOptions()): SafeErrorRecord {
  const parsed = SafeErrorRecordSchema.safeParse(describeErrorRecord(error, coreOptions(options)))
  return parsed.success ? parsed.data : UNSERIALIZABLE_RECORD
}

const validatedDescriber: ErrorDescriber = (error, options) => describeError(error, options)

export function safeErrorLogFields(
  error: unknown,
  options: SafeErrorOptions = defaultSafeErrorOptions(),
): Record<string, unknown> {
  return coreSafeErrorLogFields(error, coreOptions(options), validatedDescriber)
}

export function sanitizeErrorContext(
  context: Record<string, unknown> | undefined,
  options: SafeErrorOptions = defaultSafeErrorOptions(),
): Record<string, unknown> | undefined {
  return sanitizeLogContext(context, coreOptions(options), validatedDescriber)
}

export function sanitizeErrorText(text: string): string {
  return coreSanitizeErrorText(text, secretScanRedact)
}
