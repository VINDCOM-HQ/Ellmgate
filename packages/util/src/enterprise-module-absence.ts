export const UNAVAILABLE_ENTERPRISE_MODULE_MESSAGE =
  "This module is part of the Enterprise edition and is not installed."

const MODULE_NOT_FOUND_CODES: ReadonlySet<string> = new Set(["ERR_MODULE_NOT_FOUND", "MODULE_NOT_FOUND"])

type ErrorFields = {
  readonly code?: unknown
  readonly message?: unknown
  readonly specifier?: unknown
}

function fieldsOf(error: unknown): ErrorFields {
  return typeof error === "object" && error !== null ? (error as ErrorFields) : {}
}

export function packageNameOf(specifier: string): string {
  const segments = specifier.split("/")
  return specifier.startsWith("@") ? segments.slice(0, 2).join("/") : (segments[0] ?? specifier)
}

function namesMissingPackage(fields: ErrorFields, specifier: string): boolean {
  if (fields.specifier === specifier) return true
  const message = typeof fields.message === "string" ? fields.message : ""
  const pkg = packageNameOf(specifier)
  return message.includes(`'${pkg}'`) || message.includes(`"${pkg}"`) || message.includes(`'${specifier}'`)
}

export function isEnterpriseModuleAbsent(error: unknown, specifier: string): boolean {
  const fields = fieldsOf(error)
  if (fields.message === UNAVAILABLE_ENTERPRISE_MODULE_MESSAGE) return true
  if (typeof fields.code !== "string" || !MODULE_NOT_FOUND_CODES.has(fields.code)) return false
  return namesMissingPackage(fields, specifier)
}
