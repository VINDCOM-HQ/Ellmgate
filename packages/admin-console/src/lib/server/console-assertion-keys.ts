import { now } from "@vindcom/admin-console-core/clock"
import { sqlNow } from "@vindcom/admin-console-core/sql-clock"
import { and, asc, eq, lt } from "drizzle-orm"
import { z } from "zod"
import { TrustedIssuersDocument } from "@vindcom/platform-core/internal-api/trusted-issuers"
import { db } from "#db"
import { consoleAssertionKeyTable } from "#schema"
import type { SealedFieldFamily } from "#lib/server/sealed-field-families.ts"
import { encodeSealedFieldAad } from "#lib/server/sealed-fields.ts"
import { openTenantValue, sealTenantValue } from "#lib/server/tenant-seal.ts"

export namespace ConsoleAssertionKeys {
  export const ASSERTION_KEY_FAMILY: SealedFieldFamily = "console_assertion_key.private_key"
  export const PURPOSE = "console-assertion-key"
  export const KID_PREFIX = "ca1-"
  export const ROTATION_AGE_MS = 30 * 24 * 60 * 60 * 1000
  export const PUBLISH_LEAD_MS = 15 * 60 * 1000
  export const RETIRED_PUBLISH_MS = 15 * 60 * 1000
  export const ALGORITHM = "RS256"

  const RSA_PARAMS = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } as const
  const SealedPrivateKey = z.strictObject({ pkcs8: z.string().min(1) })
  const PublicJwk = TrustedIssuersDocument.PublicSigningKey

  type KeyRow = typeof consoleAssertionKeyTable.$inferSelect
  export type PublicSigningKey = TrustedIssuersDocument.PublicSigningKey
  export type SigningKey = { readonly kid: string; readonly privateKey: CryptoKey }

  const imported = new Map<string, CryptoKey>()

  export function aad(tenantId: string, kid: string): Uint8Array {
    return encodeSealedFieldAad({ tenant: tenantId, purpose: PURPOSE, kid })
  }

  function base64Url(bytes: Uint8Array): string {
    return Buffer.from(bytes).toString("base64url")
  }

  function arrayBufferOf(encoded: string): ArrayBuffer {
    const bytes = Buffer.from(encoded, "base64url")
    const buffer = new ArrayBuffer(bytes.byteLength)
    new Uint8Array(buffer).set(bytes)
    return buffer
  }

  async function thumbprint(jwk: JsonWebKey): Promise<string> {
    const canonical = JSON.stringify({ e: jwk.e, kty: jwk.kty, n: jwk.n })
    return base64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical))))
  }

  async function generate(tenantId: string) {
    const pair = await crypto.subtle.generateKey(
      { ...RSA_PARAMS, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
      true,
      ["sign", "verify"],
    )
    const exported = await crypto.subtle.exportKey("jwk", pair.publicKey)
    const kid = `${KID_PREFIX}${await thumbprint(exported)}`
    const publicJwk = PublicJwk.parse({
      kty: exported.kty,
      n: exported.n,
      e: exported.e,
      alg: ALGORITHM,
      use: "sig",
      kid,
    })
    const pkcs8 = base64Url(new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey)))
    const privateKeyEnc = await sealTenantValue(ASSERTION_KEY_FAMILY, tenantId, { pkcs8 }, { aad: aad(tenantId, kid) })
    return { kid, publicJwk, privateKeyEnc }
  }

  async function insertGenerated(tenantId: string, status: "active" | "next"): Promise<void> {
    const generated = await generate(tenantId)
    await db()
      .insert(consoleAssertionKeyTable)
      .values({
        tenantId,
        kid: generated.kid,
        publicJwk: generated.publicJwk,
        privateKeyEnc: generated.privateKeyEnc,
        status,
        createdAt: sqlNow(),
        activatedAt: status === "active" ? sqlNow() : null,
      })
      .onConflictDoNothing()
  }

  async function rowsOf(tenantId: string): Promise<KeyRow[]> {
    return db()
      .select()
      .from(consoleAssertionKeyTable)
      .where(eq(consoleAssertionKeyTable.tenantId, tenantId))
      .orderBy(asc(consoleAssertionKeyTable.createdAt))
  }

  async function activeRow(tenantId: string): Promise<KeyRow | undefined> {
    const [row] = await db()
      .select()
      .from(consoleAssertionKeyTable)
      .where(and(eq(consoleAssertionKeyTable.tenantId, tenantId), eq(consoleAssertionKeyTable.status, "active")))
      .limit(1)
    return row
  }

  function olderThan(value: Date | null, ageMs: number): boolean {
    return value !== null && now().getTime() - value.getTime() >= ageMs
  }

  async function promote(tenantId: string, next: KeyRow): Promise<void> {
    await db().transaction(async (tx) => {
      await tx
        .update(consoleAssertionKeyTable)
        .set({ status: "retired", retiredAt: sqlNow() })
        .where(and(eq(consoleAssertionKeyTable.tenantId, tenantId), eq(consoleAssertionKeyTable.status, "active")))
      await tx
        .update(consoleAssertionKeyTable)
        .set({ status: "active", activatedAt: sqlNow() })
        .where(and(eq(consoleAssertionKeyTable.id, next.id), eq(consoleAssertionKeyTable.status, "next")))
    })
  }

  async function pruneRetired(tenantId: string): Promise<void> {
    await db()
      .delete(consoleAssertionKeyTable)
      .where(
        and(
          eq(consoleAssertionKeyTable.tenantId, tenantId),
          eq(consoleAssertionKeyTable.status, "retired"),
          lt(consoleAssertionKeyTable.retiredAt, new Date(now().getTime() - RETIRED_PUBLISH_MS)),
        ),
      )
  }

  async function maintain(tenantId: string): Promise<void> {
    const rows = await rowsOf(tenantId)
    const active = rows.find((row) => row.status === "active")
    const next = rows.find((row) => row.status === "next")
    if (!active) {
      await insertGenerated(tenantId, "active")
      return
    }
    if (next && olderThan(next.createdAt, PUBLISH_LEAD_MS)) {
      await promote(tenantId, next)
      return
    }
    if (!next && olderThan(active.activatedAt, ROTATION_AGE_MS)) await insertGenerated(tenantId, "next")
  }

  function published(row: KeyRow): PublicSigningKey[] {
    const parsed = PublicJwk.safeParse(row.publicJwk)
    if (!parsed.success || parsed.data.kid !== row.kid) return []
    const recentlyRetired = row.status === "retired" && !olderThan(row.retiredAt, RETIRED_PUBLISH_MS)
    return row.status === "retired" && !recentlyRetired ? [] : [parsed.data]
  }

  export async function publish(tenantId: string): Promise<PublicSigningKey[]> {
    await maintain(tenantId)
    await pruneRetired(tenantId)
    const keys = (await rowsOf(tenantId)).flatMap(published)
    return [...keys].sort((left, right) => (left.kid < right.kid ? -1 : left.kid > right.kid ? 1 : 0))
  }

  export async function hasActiveKey(tenantId: string): Promise<boolean> {
    return (await activeRow(tenantId)) !== undefined
  }

  async function importPrivateKey(row: KeyRow): Promise<CryptoKey> {
    const cached = imported.get(row.kid)
    if (cached) return cached
    const payload = await openTenantValue<unknown>(ASSERTION_KEY_FAMILY, row.tenantId, row.privateKeyEnc, {
      aad: aad(row.tenantId, row.kid),
    })
    const pkcs8 = arrayBufferOf(SealedPrivateKey.parse(payload).pkcs8)
    const privateKey = await crypto.subtle.importKey("pkcs8", pkcs8, RSA_PARAMS, false, ["sign"])
    imported.set(row.kid, privateKey)
    return privateKey
  }

  export async function signingKey(tenantId: string): Promise<SigningKey | null> {
    const row = await activeRow(tenantId)
    if (!row) return null
    return { kid: row.kid, privateKey: await importPrivateKey(row) }
  }

  function jsonPart(value: unknown): string {
    return base64Url(new TextEncoder().encode(JSON.stringify(value)))
  }

  export async function signJwt(
    key: SigningKey,
    payload: Readonly<Record<string, unknown>>,
    typ: string,
  ): Promise<string> {
    const signingInput = `${jsonPart({ alg: ALGORITHM, kid: key.kid, typ })}.${jsonPart(payload)}`
    const signature = await crypto.subtle.sign(RSA_PARAMS, key.privateKey, new TextEncoder().encode(signingInput))
    return `${signingInput}.${base64Url(new Uint8Array(signature))}`
  }

  export function clearCache(): void {
    imported.clear()
  }
}
