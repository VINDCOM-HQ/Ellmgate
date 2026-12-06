import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, desc, eq, inArray } from "drizzle-orm"
import { z } from "zod"
import { ConfigSignature } from "@vindcom/platform-core/security/config-signature"
import { db } from "#db"
import { configSigningKeyTable } from "#schema"
import { encodeSealedFieldAad } from "#lib/server/sealed-fields.ts"
import { openTenantValue, sealTenantValue } from "#lib/server/tenant-seal.ts"
import { loadPublishedRecovery } from "#lib/server/disaster-recovery/published-recovery.ts"

export const CONFIG_SIGNING_KEY_PURPOSE = "config-signing-key"
const CACHE_TTL_MS = 60_000
const MAX_CHAIN_LINKS = 4

type KeyRow = typeof configSigningKeyTable.$inferSelect

export type SigningMaterial = {
  readonly tenantId: string
  readonly kid: string
  readonly publicKey: string
  readonly privateKey: CryptoKey
  readonly next?: ConfigSignature.Link
  readonly chain: readonly ConfigSignature.Link[]
  readonly recovery?: ConfigSignature.RecoveryKey
}

export type RestoredSigningKey = {
  readonly kid: string
  readonly publicKey: string
  readonly privateKeyPkcs8: string
  readonly endorsement: ConfigSignature.Link
}

export type PublicKeyInfo = {
  readonly tenantId: string
  readonly active: ConfigSignature.PublicKey
  readonly next?: ConfigSignature.PublicKey
  readonly chain: readonly ConfigSignature.Link[]
}

const SealedPrivateKey = z.strictObject({ pkcs8: z.string().min(1) })

const cache = new Map<string, { material: SigningMaterial; at: number }>()

export class ConfigSigningKeyRotationError extends Error {
  constructor(readonly code: "no_next_key") {
    super("No prepared config signing key to promote")
    this.name = "ConfigSigningKeyRotationError"
  }
}

export class RestoredSigningKeyConflictError extends Error {
  constructor() {
    super("A different config signing key is already active for this deployment")
    this.name = "RestoredSigningKeyConflictError"
  }
}

const CONFIG_SIGNING_KEY_FAMILY = "config_signing_key.private_key"

export function privateKeyAad(tenantId: string, kid: string): Uint8Array {
  return encodeSealedFieldAad({ tenant: tenantId, purpose: CONFIG_SIGNING_KEY_PURPOSE, kid })
}

async function sealPrivateKey(tenantId: string, kid: string, pkcs8: string): Promise<string> {
  return sealTenantValue(CONFIG_SIGNING_KEY_FAMILY, tenantId, { pkcs8 }, { aad: privateKeyAad(tenantId, kid) })
}

async function openPrivateKey(row: KeyRow): Promise<CryptoKey> {
  const payload = await openTenantValue<unknown>(CONFIG_SIGNING_KEY_FAMILY, row.tenantId, row.privateKeyEnc, {
    aad: privateKeyAad(row.tenantId, row.kid),
  })
  return ConfigSignature.importPrivateKey(SealedPrivateKey.parse(payload).pkcs8)
}

async function selectByStatus(tenantId: string, status: "active" | "next"): Promise<KeyRow | undefined> {
  const [row] = await db()
    .select()
    .from(configSigningKeyTable)
    .where(and(eq(configSigningKeyTable.tenantId, tenantId), eq(configSigningKeyTable.status, status)))
    .limit(1)
  return row
}

async function insertGeneratedKey(
  tenantId: string,
  status: "active" | "next",
  endorse?: (subject: ConfigSignature.PublicKey) => Promise<ConfigSignature.Link>,
): Promise<void> {
  const generated = await ConfigSignature.generateKeyPair()
  const endorsement = endorse ? await endorse({ kid: generated.kid, publicKey: generated.publicKey }) : null
  await db()
    .insert(configSigningKeyTable)
    .values({
      tenantId,
      kid: generated.kid,
      publicKey: generated.publicKey,
      privateKeyEnc: await sealPrivateKey(tenantId, generated.kid, generated.privateKeyPkcs8),
      status,
      endorsement,
      activatedAt: status === "active" ? new Date() : null,
    })
    .onConflictDoNothing()
}

export async function getOrCreateActiveKey(tenantId: string): Promise<KeyRow> {
  const existing = await selectByStatus(tenantId, "active")
  if (existing) return existing
  await insertGeneratedKey(tenantId, "active")
  const created = await selectByStatus(tenantId, "active")
  if (!created) throw new Error("Config signing key could not be provisioned")
  return created
}

export async function installRestoredActiveKey(tenantId: string, key: RestoredSigningKey): Promise<KeyRow> {
  const existing = await selectByStatus(tenantId, "active")
  if (!existing) {
    await db()
      .insert(configSigningKeyTable)
      .values({
        tenantId,
        kid: key.kid,
        publicKey: key.publicKey,
        privateKeyEnc: await sealPrivateKey(tenantId, key.kid, key.privateKeyPkcs8),
        status: "active",
        endorsement: key.endorsement,
        activatedAt: new Date(),
      })
      .onConflictDoNothing()
  }
  const installed = await selectByStatus(tenantId, "active")
  if (!installed || installed.kid !== key.kid || installed.publicKey !== key.publicKey) {
    throw new RestoredSigningKeyConflictError()
  }
  invalidateConfigSigningCache(tenantId)
  return installed
}

export function invalidateConfigSigningCache(tenantId?: string): void {
  if (tenantId) cache.delete(tenantId)
  else cache.clear()
}

export async function prepareRotation(tenantId: string): Promise<KeyRow> {
  const active = await getOrCreateActiveKey(tenantId)
  const existing = await selectByStatus(tenantId, "next")
  if (existing) return existing
  const endorserKey = await openPrivateKey(active)
  await insertGeneratedKey(tenantId, "next", (subject) =>
    ConfigSignature.endorse({ endorserKey, endorserKid: active.kid, tenantId, subject }),
  )
  invalidateConfigSigningCache(tenantId)
  const next = await selectByStatus(tenantId, "next")
  if (!next) throw new Error("Config signing key rotation could not be prepared")
  return next
}

export async function promoteRotation(tenantId: string): Promise<KeyRow> {
  const promoted = await db().transaction(async (tx) => {
    const [next] = await tx
      .select()
      .from(configSigningKeyTable)
      .where(and(eq(configSigningKeyTable.tenantId, tenantId), eq(configSigningKeyTable.status, "next")))
      .for("update")
      .limit(1)
    if (!next) throw new ConfigSigningKeyRotationError("no_next_key")
    const now = new Date()
    await tx
      .update(configSigningKeyTable)
      .set({ status: "retired", retiredAt: now })
      .where(and(eq(configSigningKeyTable.tenantId, tenantId), eq(configSigningKeyTable.status, "active")))
    const [row] = await tx
      .update(configSigningKeyTable)
      .set({ status: "active", activatedAt: now })
      .where(eq(configSigningKeyTable.id, next.id))
      .returning()
    return row ?? next
  })
  invalidateConfigSigningCache(tenantId)
  return promoted
}

function linkOf(endorsement: KeyRow["endorsement"]): ConfigSignature.Link | null {
  const parsed = ConfigSignature.Link.safeParse(endorsement)
  return parsed.success ? parsed.data : null
}

async function loadChain(tenantId: string): Promise<ConfigSignature.Link[]> {
  const rows = await db()
    .select({ endorsement: configSigningKeyTable.endorsement })
    .from(configSigningKeyTable)
    .where(
      and(eq(configSigningKeyTable.tenantId, tenantId), inArray(configSigningKeyTable.status, ["active", "retired"])),
    )
    .orderBy(desc(configSigningKeyTable.createdAt))
    .limit(MAX_CHAIN_LINKS)
  return rows
    .map((row) => linkOf(row.endorsement))
    .filter((link): link is ConfigSignature.Link => link !== null)
    .reverse()
}

export async function loadSigningMaterial(tenantId: string): Promise<SigningMaterial> {
  const cached = cache.get(tenantId)
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached.material
  const active = await getOrCreateActiveKey(tenantId)
  const nextRow = await selectByStatus(tenantId, "next")
  const next = nextRow ? linkOf(nextRow.endorsement) : null
  const recovery = await loadPublishedRecovery(tenantId)
  const material: SigningMaterial = {
    tenantId,
    kid: active.kid,
    publicKey: active.publicKey,
    privateKey: await openPrivateKey(active),
    ...(next ? { next } : {}),
    chain: await loadChain(tenantId),
    ...(recovery ? { recovery } : {}),
  }
  cache.set(tenantId, { material, at: Date.now() })
  return material
}

export async function loadPublicKeyInfo(tenantId: string): Promise<PublicKeyInfo> {
  const material = await loadSigningMaterial(tenantId)
  return {
    tenantId,
    active: { kid: material.kid, publicKey: material.publicKey },
    ...(material.next ? { next: { kid: material.next.kid, publicKey: material.next.publicKey } } : {}),
    chain: material.chain,
  }
}

export async function loadActivePublicKey(tenantId: string): Promise<ConfigSignature.PublicKey> {
  const active = await getOrCreateActiveKey(tenantId)
  return { kid: active.kid, publicKey: active.publicKey }
}

export async function listConfigSigningKeys(tenantId: string): Promise<
  Array<{
    kid: string
    publicKey: string
    status: KeyRow["status"]
    createdAt: string
    activatedAt: string | null
    retiredAt: string | null
    endorsedBy: string | null
  }>
> {
  await getOrCreateActiveKey(tenantId)
  const rows = await db()
    .select()
    .from(configSigningKeyTable)
    .where(eq(configSigningKeyTable.tenantId, tenantId))
    .orderBy(desc(configSigningKeyTable.createdAt))
    .limit(20)
  return rows.map((row) => ({
    kid: row.kid,
    publicKey: row.publicKey,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    activatedAt: row.activatedAt?.toISOString() ?? null,
    retiredAt: row.retiredAt?.toISOString() ?? null,
    endorsedBy: linkOf(row.endorsement)?.endorsedBy ?? null,
  }))
}

export type AgentConfigSignInput = {
  readonly tenantId: string
  readonly userId: string
  readonly typ: Extract<ConfigSignature.Typ, "bootstrap" | "config">
  readonly version: string
  readonly rawBody: string
  readonly request: Request
}

export async function signAgentConfigResponse(input: AgentConfigSignInput): Promise<string> {
  const material = await loadSigningMaterial(input.tenantId)
  return ConfigSignature.sign({
    nowSeconds: Math.floor(nowMs() / 1000),
    privateKey: material.privateKey,
    kid: material.kid,
    typ: input.typ,
    tenantId: input.tenantId,
    userId: input.userId,
    version: input.version,
    rawBody: input.rawBody,
    nonce: ConfigSignature.acceptableNonce(input.request.headers.get(ConfigSignature.NONCE_HEADER)),
    next: material.next,
    chain: material.chain,
    recovery: material.recovery,
  })
}
