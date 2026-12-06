import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, sep } from "node:path"
import ts from "typescript"
import { getTableConfig, PgTable } from "drizzle-orm/pg-core"
import { is } from "drizzle-orm"
import * as schema from "#schema"
import { COMMUNITY_SEALED_FIELD_FAMILIES } from "./data-key-rotation/community-families"
import { mergeSealedFieldFamilies } from "./data-key-rotation/families"
import {
  CommunitySealedFieldFamily,
  EnterpriseSealedFieldFamily,
  SealedFieldFamily,
  sealedFieldEnvelope,
} from "./sealed-field-families"
import { TENANT_CREDENTIAL_FAMILY, TenantCredentialField } from "./tenant-credential-seal"

const PACKAGE_SRC = join(import.meta.dir, "..", "..")
const CORE_SRC = join(import.meta.dir, "..", "..", "..", "..", "admin-console-core", "src")
const TEST_FILE = /\.(test|test-support|test-fixture)\.ts$/

const NOT_UNDER_TENANT_DATA_KEY: Readonly<Record<string, string>> = {
  "tenant.audit_signing_key_enc": "sealed with ENCRYPTION_KEY (audit signing key)",
  "identity_provider.admin_client_secret_enc": "sealed with ENCRYPTION_KEY (identity provider)",
  "identity_provider.webui_client_secret_enc": "sealed with ENCRYPTION_KEY (identity provider)",
  "local_issuer_key.private_key_enc": "sealed with ENCRYPTION_KEY (local issuer signing key)",
  "security_config.siem_export_signing_secret_enc": "sealed with ENCRYPTION_KEY (SIEM signing secret)",
  "dr_restore_pending.signing_private_key_enc": "sealed with its own wrapped restore key",
  "shared_session.bundle_enc": "legacy column cleared by migration 0204, never written",
}

const ENVELOPE_PRIMITIVES = new Set(["encryptWithDek", "decryptWithDek", "encryptWithDekAad", "decryptWithDekAad"])
const KEY_RING_ACCESS = new Set(["tenantKeyRing", "activeTenantDataKey", "tenantDataKeyForVersion", "getTenantDek"])
const KEYED_SEALING = new Set(["sealWithTenantKey", "openWithTenantKey"])
const FAMILY_LAST_ARGUMENT: ReadonlyMap<string, number> = new Map([
  ["encryptTenantField", 2],
  ["readTenantField", 3],
])
const FAMILY_FIRST_ARGUMENT = new Set(["sealTenantValue", "openTenantValue"])

const ENVELOPE_PRIMITIVE_FILES = new Set([
  "lib/server/envelope.ts",
  "lib/server/tenant-seal.ts",
  "lib/server/disaster-recovery/restore-pending.ts",
  "lib/server/sealed-fields.ts",
])
const UNREGISTERED_KEYED_HELPERS = new Set(["sealUserField", "openUserField"])
const KEY_RING_FILES = new Set(["lib/server/tenant-dek.ts", "lib/server/tenant-seal.ts"])
const KEY_RING_DIRECTORY = "lib/server/data-key-rotation/"
const KEYED_SEALING_FILES = new Set(["lib/server/tenant-seal.ts", "lib/server/data-key-rotation/reseal.ts"])
const FAMILY_HELPER_FILES = new Set(["lib/server/secret-fields.ts"])

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) return entry === "node_modules" ? [] : sourceFiles(path)
    return path.endsWith(".ts") && !path.endsWith(".d.ts") && !TEST_FILE.test(path) ? [path] : []
  })
}

function relativeTo(root: string, path: string): string {
  return relative(root, path).split(sep).join("/")
}

type CallSite = { readonly file: string; readonly name: string; readonly call: ts.CallExpression }

function calls(path: string, root: string): CallSite[] {
  const file = relativeTo(root, path)
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true)
  const found: CallSite[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      found.push({ file, name: node.expression.text, call: node })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

function identifierUses(path: string, root: string, names: ReadonlySet<string>): string[] {
  const file = relativeTo(root, path)
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true)
  const found: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && names.has(node.text)) found.push(`${file}: ${node.text}`)
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

const COMMUNITY_FILES = sourceFiles(PACKAGE_SRC).map((path) => ({ path, root: PACKAGE_SRC }))
const CORE_FILES = sourceFiles(CORE_SRC).map((path) => ({ path, root: CORE_SRC }))
const ALL_CALLS = [...COMMUNITY_FILES, ...CORE_FILES].flatMap(({ path, root }) => calls(path, root))

function sealedSchemaColumns(): string[] {
  return Object.values(schema)
    .filter((value): value is PgTable => is(value, PgTable))
    .flatMap((table) => {
      const config = getTableConfig(table)
      return config.columns
        .filter((column) => column.name.endsWith("_enc") && column.getSQLType() === "text")
        .map((column) => `${config.name}.${column.name}`)
    })
    .sort()
}

function literalFamily(node: ts.Expression | undefined): string | null {
  return node && ts.isStringLiteralLike(node) ? node.text : null
}

describe("sealed field family registry", () => {
  it("describes every Community family exactly once, named after its table and column", () => {
    const described = COMMUNITY_SEALED_FIELD_FAMILIES.map((descriptor) => descriptor.family).sort()
    expect(described).toEqual([...CommunitySealedFieldFamily.options].sort())
    for (const descriptor of COMMUNITY_SEALED_FIELD_FAMILIES) {
      expect(descriptor.family).toBe(`${descriptor.table}.${descriptor.column.replace(/_enc$/, "")}`)
      expect(descriptor.envelope).toBe(sealedFieldEnvelope(SealedFieldFamily.parse(descriptor.family)))
      expect(descriptor.aad === null).toBe(descriptor.envelope === "ek1")
    }
  })

  it("registers every sealed column in the Community schema or names the key that seals it instead", () => {
    const registered = new Set(
      COMMUNITY_SEALED_FIELD_FAMILIES.map((descriptor) => `${descriptor.table}.${descriptor.column}`),
    )
    const unaccounted = sealedSchemaColumns().filter(
      (column) => !registered.has(column) && NOT_UNDER_TENANT_DATA_KEY[column] === undefined,
    )
    expect(unaccounted).toEqual([])
    const stale = Object.keys(NOT_UNDER_TENANT_DATA_KEY).filter((column) => !sealedSchemaColumns().includes(column))
    expect(stale).toEqual([])
  })

  it("maps every tenant credential field to a registered tenant credential family", () => {
    for (const field of TenantCredentialField.options) {
      expect(CommunitySealedFieldFamily.options).toContain(TENANT_CREDENTIAL_FAMILY[field])
    }
  })

  it("keeps the Enterprise seam family names out of the Community descriptors", () => {
    const described = new Set(COMMUNITY_SEALED_FIELD_FAMILIES.map((descriptor) => descriptor.family))
    for (const family of EnterpriseSealedFieldFamily.options) expect(described.has(family)).toBe(false)
  })
})

describe("every tenant data key seal and open names a registered family", () => {
  it("calls the envelope primitives only from the envelope, the key ring seal and the restore key", () => {
    const offenders = ALL_CALLS.filter(
      (site) => ENVELOPE_PRIMITIVES.has(site.name) && !ENVELOPE_PRIMITIVE_FILES.has(site.file),
    ).map((site) => `${site.file}: ${site.name}`)
    expect(offenders).toEqual([])
  })

  it("never calls the per-user sealing helpers, which take a raw key and have no registered family yet", () => {
    const offenders = ALL_CALLS.filter((site) => UNREGISTERED_KEYED_HELPERS.has(site.name)).map(
      (site) => `${site.file}: ${site.name}`,
    )
    expect(offenders).toEqual([])
  })

  it("reaches the key ring only through the seal module and the rotation job", () => {
    const offenders = [...COMMUNITY_FILES, ...CORE_FILES]
      .filter(({ path, root }) => {
        const file = relativeTo(root, path)
        return !KEY_RING_FILES.has(file) && !file.startsWith(KEY_RING_DIRECTORY)
      })
      .flatMap(({ path, root }) => identifierUses(path, root, KEY_RING_ACCESS))
    expect(offenders).toEqual([])
  })

  it("seals with an explicit key only in the seal module and the re-seal batch", () => {
    const offenders = ALL_CALLS.filter(
      (site) => KEYED_SEALING.has(site.name) && !KEYED_SEALING_FILES.has(site.file),
    ).map((site) => `${site.file}: ${site.name}`)
    expect(offenders).toEqual([])
  })

  it("passes a registered family literal to every encryptTenantField and readTenantField call", () => {
    const sites = ALL_CALLS.filter((site) => FAMILY_LAST_ARGUMENT.has(site.name) && !FAMILY_HELPER_FILES.has(site.file))
    expect(sites.length).toBeGreaterThan(40)
    const offenders = sites
      .filter((site) => {
        const position = FAMILY_LAST_ARGUMENT.get(site.name) ?? -1
        const family = literalFamily(site.call.arguments[position])
        return family === null || !SealedFieldFamily.safeParse(family).success
      })
      .map((site) => `${site.file}:${site.name}`)
    expect(offenders).toEqual([])
  })

  it("names a registered family, a typed family constant or a family map on every sealTenantValue and openTenantValue call", () => {
    const sites = ALL_CALLS.filter((site) => FAMILY_FIRST_ARGUMENT.has(site.name))
    expect(sites.length).toBeGreaterThan(0)
    const offenders = sites
      .filter((site) => {
        const [first] = site.call.arguments
        if (!first) return true
        const family = literalFamily(first)
        if (family !== null) return !SealedFieldFamily.safeParse(family).success
        if (site.file === "lib/server/tenant-seal.ts" || FAMILY_HELPER_FILES.has(site.file)) return false
        return !(ts.isIdentifier(first) && /_FAMILY$/.test(first.text)) && !ts.isElementAccessExpression(first)
      })
      .map((site) => `${site.file}:${site.name}`)
    expect(offenders).toEqual([])
  })
})

describe("merging Enterprise families through the seam", () => {
  const seam = EnterpriseSealedFieldFamily.options.map((family) => ({
    family,
    table: family.split(".")[0] ?? "",
    idColumn: "id",
    tenantColumn: "tenant_id",
    column: `${family.split(".")[1] ?? ""}_enc`,
    envelope: "ek1" as const,
    contextColumns: [],
    aad: null,
  }))

  it("uses only the Community families when the Enterprise package is absent", () => {
    const merged = mergeSealedFieldFamilies(COMMUNITY_SEALED_FIELD_FAMILIES, { kind: "absent" })
    expect(merged.kind).toBe("ready")
    expect(merged.kind === "ready" ? merged.descriptors.length : 0).toBe(COMMUNITY_SEALED_FIELD_FAMILIES.length)
  })

  it("adds the Enterprise families when the module supplies every seam family", () => {
    const merged = mergeSealedFieldFamilies(COMMUNITY_SEALED_FIELD_FAMILIES, { kind: "loaded", families: seam })
    expect(merged.kind === "ready" ? merged.descriptors.length : 0).toBe(
      COMMUNITY_SEALED_FIELD_FAMILIES.length + seam.length,
    )
  })

  it("blocks rotation when the installed Enterprise module fails to load", () => {
    expect(mergeSealedFieldFamilies(COMMUNITY_SEALED_FIELD_FAMILIES, { kind: "failed" })).toEqual({
      kind: "blocked",
      reason: "enterprise_families_unavailable",
    })
  })

  it("blocks rotation when a seam family has no Enterprise descriptor", () => {
    expect(
      mergeSealedFieldFamilies(COMMUNITY_SEALED_FIELD_FAMILIES, { kind: "loaded", families: seam.slice(1) }),
    ).toEqual({
      kind: "blocked",
      reason: "family_descriptor_missing",
    })
  })

  it.each([
    ["an unregistered family", { family: "made_up.thing" }],
    ["a Community family", { family: "llm_config.provider_config" }],
    ["an unsafe table name", { table: "canary_token; drop table tenant" }],
    ["a mismatched envelope", { envelope: "ek2" as const }],
  ])("blocks rotation for an Enterprise descriptor with %s", (_label, change) => {
    const [first, ...rest] = seam
    const families = [{ ...first!, ...change }, ...rest]
    expect(mergeSealedFieldFamilies(COMMUNITY_SEALED_FIELD_FAMILIES, { kind: "loaded", families })).toEqual({
      kind: "blocked",
      reason: "family_descriptor_invalid",
    })
  })
})
