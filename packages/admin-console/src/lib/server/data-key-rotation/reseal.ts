import { sql, type SQL } from "drizzle-orm"
import { z } from "zod"
import type { runInTenantRlsScope } from "#db"
import { envelopeLabelPatterns, envelopePrefixPatterns } from "#lib/server/envelope.ts"
import { registeredSealedFieldFamily } from "#lib/server/sealed-field-families.ts"
import type { TenantDataKey } from "#lib/server/tenant-dek.ts"
import { openWithTenantKey, sealedKeyVersion, sealWithTenantKey } from "#lib/server/tenant-seal.ts"
import type { SealedFieldFamilyDescriptor } from "./descriptor"

export type TenantTx = Parameters<Parameters<typeof runInTenantRlsScope>[1]>[0]

export type ResealBatch = {
  readonly rows: number
  readonly resealed: number
  readonly unreadable: number
  readonly lastId: string | null
}

export type KeyForVersion = (version: number) => Promise<string>

export type UnreadableReport = (family: string, error: unknown) => void

const ID_ALIAS = "__id"
const TENANT_ALIAS = "__tenant"
const CIPHERTEXT_ALIAS = "__ciphertext"

const BatchRow = z
  .object({ [ID_ALIAS]: z.string(), [TENANT_ALIAS]: z.string(), [CIPHERTEXT_ALIAS]: z.string() })
  .catchall(z.string().nullable())

const CountRow = z.object({ pending: z.coerce.number().int().min(0) })

const PlainPayload = z.record(z.string(), z.unknown())

export function pendingFilter(column: SQL, targetVersion: number): SQL {
  const [ek1, ek2] = envelopePrefixPatterns()
  const [labelled1, labelled2] = envelopeLabelPatterns(targetVersion)
  return sql`${column} IS NOT NULL
    AND (${column} LIKE ${ek1} OR ${column} LIKE ${ek2})
    AND ${column} NOT LIKE ${labelled1}
    AND ${column} NOT LIKE ${labelled2}`
}

function selectList(descriptor: SealedFieldFamilyDescriptor): SQL {
  const context = descriptor.contextColumns.map(
    (column) => sql`${sql.identifier(column)}::text AS ${sql.identifier(column)}`,
  )
  return sql.join(
    [
      sql`${sql.identifier(descriptor.idColumn)}::text AS ${sql.identifier(ID_ALIAS)}`,
      sql`${sql.identifier(descriptor.tenantColumn)}::text AS ${sql.identifier(TENANT_ALIAS)}`,
      sql`${sql.identifier(descriptor.column)} AS ${sql.identifier(CIPHERTEXT_ALIAS)}`,
      ...context,
    ],
    sql`, `,
  )
}

function rowContext(
  descriptor: SealedFieldFamilyDescriptor,
  row: z.infer<typeof BatchRow>,
): Readonly<Record<string, string | null>> {
  const context = Object.fromEntries(descriptor.contextColumns.map((column) => [column, row[column] ?? null]))
  return { ...context, [descriptor.idColumn]: row[ID_ALIAS], [descriptor.tenantColumn]: row[TENANT_ALIAS] }
}

async function resealedValue(
  descriptor: SealedFieldFamilyDescriptor,
  row: z.infer<typeof BatchRow>,
  target: TenantDataKey,
  keyFor: KeyForVersion,
): Promise<string> {
  const family = registeredSealedFieldFamily(descriptor.family)
  const ciphertext = row[CIPHERTEXT_ALIAS]
  const aad = descriptor.aad ? descriptor.aad(rowContext(descriptor, row)) : null
  const source = await keyFor(sealedKeyVersion(ciphertext))
  const plain = PlainPayload.parse(await openWithTenantKey<unknown>(family, ciphertext, source, aad))
  return sealWithTenantKey(family, plain, target, aad)
}

async function storeResealed(
  tx: TenantTx,
  descriptor: SealedFieldFamilyDescriptor,
  row: z.infer<typeof BatchRow>,
  next: string,
): Promise<number> {
  const column = sql.identifier(descriptor.column)
  const updated = await tx.execute(sql`
    UPDATE ${sql.identifier(descriptor.table)} SET ${column} = ${next}
    WHERE ${sql.identifier(descriptor.idColumn)} = ${row[ID_ALIAS]} AND ${column} = ${row[CIPHERTEXT_ALIAS]}
  `)
  return updated.count ?? 0
}

async function resealOne(
  params: Parameters<typeof resealBatch>[0],
  row: z.infer<typeof BatchRow>,
): Promise<{ resealed: number; unreadable: number }> {
  const next = await resealedValue(params.descriptor, row, params.target, params.keyFor).catch((error: unknown) => {
    params.reportUnreadable(params.descriptor.family, error)
    return null
  })
  if (next === null) return { resealed: 0, unreadable: 1 }
  return { resealed: await storeResealed(params.tx, params.descriptor, row, next), unreadable: 0 }
}

export async function resealBatch(params: {
  readonly tx: TenantTx
  readonly descriptor: SealedFieldFamilyDescriptor
  readonly tenantId: string
  readonly target: TenantDataKey
  readonly keyFor: KeyForVersion
  readonly cursor: string | null
  readonly batchSize: number
  readonly reportUnreadable: UnreadableReport
}): Promise<ResealBatch> {
  const { tx, descriptor, target } = params
  const id = sql.identifier(descriptor.idColumn)
  const after = params.cursor === null ? sql`` : sql`AND ${id} > ${params.cursor}`
  const rows = z.array(BatchRow).parse(
    Array.from(
      await tx.execute(sql`
        SELECT ${selectList(descriptor)}
        FROM ${sql.identifier(descriptor.table)}
        WHERE ${sql.identifier(descriptor.tenantColumn)} = ${params.tenantId}
          AND ${pendingFilter(sql`${sql.identifier(descriptor.column)}`, target.version)}
          ${after}
        ORDER BY ${id}
        LIMIT ${params.batchSize}
        FOR UPDATE SKIP LOCKED
      `),
    ),
  )
  const outcomes = await rows.reduce<Promise<{ resealed: number; unreadable: number }>>(
    async (running, row) => {
      const totals = await running
      const outcome = await resealOne(params, row)
      return { resealed: totals.resealed + outcome.resealed, unreadable: totals.unreadable + outcome.unreadable }
    },
    Promise.resolve({ resealed: 0, unreadable: 0 }),
  )
  return { rows: rows.length, ...outcomes, lastId: rows.at(-1)?.[ID_ALIAS] ?? null }
}

export async function countPending(
  tx: TenantTx,
  table: string,
  tenantColumn: string,
  column: string,
  tenantId: string,
  targetVersion: number,
): Promise<number> {
  const [row] = Array.from(
    await tx.execute(sql`
      SELECT count(*) AS pending FROM ${sql.identifier(table)}
      WHERE ${sql.identifier(tenantColumn)} = ${tenantId}
        AND ${pendingFilter(sql`${sql.identifier(column)}`, targetVersion)}
    `),
  )
  return CountRow.parse(row).pending
}
