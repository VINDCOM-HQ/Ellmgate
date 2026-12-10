import path from "node:path"
import { EnrollmentLifecycle } from "../../../packages/platform-core/src/schemas/enrollment-lifecycle"

export const REPO_ROOT = path.resolve(import.meta.dir, "../../..")
export const MDM_ROOT = path.resolve(import.meta.dir, "..")
export const FIXTURE_DIRECTORY = path.join(REPO_ROOT, "packages/platform-core/test/fixtures/enrollment")
export const ENGINE_ENROLLMENT_DIRECTORY = path.join(
  REPO_ROOT,
  "packages/ellmgate-engine/crates/ellmgate-engine/src/enrollment",
)

export const ENGINE_CLI = {
  linux: "/usr/bin/ellmgate-engine",
  macos: "/Library/Application Support/ellmgate/bin/ellmgate-engine",
  windowsDirectory: "Ellmgate",
  windowsFile: "ellmgate-engine.exe",
} as const

export const RETIRED_POLICY_FIELDS: readonly string[] = ["allowUserUnenroll"]
export const RETIRED_VALUE_PATTERN = /allow_?user_?unenroll/i

export function withoutRetiredFields(policy: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(policy).filter(([field]) => !RETIRED_POLICY_FIELDS.includes(field)))
}

export type Encoding = "text" | "json" | "flag"

export interface PolicyValueContract {
  readonly name: string
  readonly field: string
  readonly encoding: Encoding
  readonly registryType: "REG_SZ" | "REG_DWORD"
  readonly plistType: "string" | "boolean"
  readonly required: boolean
}

export interface MdmContract {
  readonly registry: { readonly hive: string; readonly key: string; readonly view: string }
  readonly preferenceDomain: string
  readonly machinePolicyFile: string
  readonly machineRecordFile: string
  readonly machineDirectories: Readonly<Record<"windows" | "macos" | "linux", string>>
  readonly values: readonly PolicyValueContract[]
}

export type NativeValue =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "number"; readonly value: number }

const ENCODINGS: readonly Encoding[] = ["text", "json", "flag"]

function isValueContract(value: unknown): value is PolicyValueContract {
  if (typeof value !== "object" || value === null) return false
  const entry = value as Record<string, unknown>
  return (
    typeof entry.name === "string" &&
    typeof entry.field === "string" &&
    ENCODINGS.includes(entry.encoding as Encoding) &&
    (entry.registryType === "REG_SZ" || entry.registryType === "REG_DWORD") &&
    (entry.plistType === "string" || entry.plistType === "boolean") &&
    typeof entry.required === "boolean"
  )
}

export async function readText(relativeToRepo: string): Promise<string> {
  return Bun.file(path.join(REPO_ROOT, relativeToRepo)).text()
}

export async function loadContract(): Promise<MdmContract> {
  const raw: unknown = await Bun.file(path.join(FIXTURE_DIRECTORY, "mdm-policy-values.json")).json()
  const contract = raw as MdmContract
  if (!Array.isArray(contract.values) || !contract.values.every(isValueContract)) {
    throw new Error("mdm-policy-values.json has an invalid values list")
  }
  return contract
}

export function engineDocument(
  contract: MdmContract,
  values: ReadonlyMap<string, NativeValue>,
): Record<string, unknown> | null {
  const entries: [string, unknown][] = []
  for (const entry of contract.values) {
    const value = values.get(entry.name)
    if (value === undefined) continue
    if (entry.encoding === "json" && value.kind === "text") {
      try {
        entries.push([entry.field, JSON.parse(value.value)])
      } catch {
        return null
      }
      continue
    }
    if (entry.encoding === "flag" && value.kind === "number") {
      entries.push([entry.field, value.value !== 0])
      continue
    }
    if (entry.encoding === "text" && value.kind === "text") {
      entries.push([entry.field, value.value])
      continue
    }
    return null
  }
  return Object.fromEntries(entries)
}

export function parsePolicy(document: unknown): EnrollmentLifecycle.DocumentResult<EnrollmentLifecycle.Policy> {
  return EnrollmentLifecycle.parseDocument(EnrollmentLifecycle.Policy, JSON.stringify(document))
}

export function encodeRegistry(
  contract: MdmContract,
  policy: Readonly<Record<string, unknown>>,
): ReadonlyMap<string, NativeValue> {
  const byField = new Map(contract.values.map((entry) => [entry.field, entry]))
  return new Map<string, NativeValue>(
    Object.entries(policy).map(([field, value]) => {
      const entry = byField.get(field)
      if (!entry) throw new Error(`Policy field ${field} has no managed value name`)
      if (entry.encoding === "flag") return [entry.name, { kind: "number", value: value ? 1 : 0 }] as const
      if (entry.encoding === "json") return [entry.name, { kind: "text", value: JSON.stringify(value) }] as const
      return [entry.name, { kind: "text", value: String(value) }] as const
    }),
  )
}

export { EnrollmentLifecycle }
