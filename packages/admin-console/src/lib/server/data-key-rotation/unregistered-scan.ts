import { sql } from "drizzle-orm"
import { z } from "zod"
import { SealedFieldFamilies } from "@vindcom/platform-core/enterprise-contracts/sealed-field-families"
import type { SealedFieldFamilyDescriptor } from "./descriptor"
import type { UnregisteredColumn } from "./progress"
import { countPending, type TenantTx } from "./reseal"

const SEALED_COLUMN_SUFFIX = "%\\_enc"
const TENANT_COLUMN = "tenant_id"
const TENANT_TABLE = "tenant"
const TENANT_TABLE_ID = "id"

const CandidateRow = z.object({
  table_name: z.string().regex(SealedFieldFamilies.IDENTIFIER_PATTERN),
  column_name: z.string().regex(SealedFieldFamilies.IDENTIFIER_PATTERN),
  tenant_column: z.string().regex(SealedFieldFamilies.IDENTIFIER_PATTERN),
})
type Candidate = z.infer<typeof CandidateRow>

async function candidateColumns(tx: TenantTx): Promise<Candidate[]> {
  const rows = await tx.execute(sql`
    SELECT c.table_name, c.column_name,
      CASE WHEN c.table_name = ${TENANT_TABLE} THEN ${TENANT_TABLE_ID} ELSE ${TENANT_COLUMN} END AS tenant_column
    FROM information_schema.columns c
    JOIN information_schema.tables t
      ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
    WHERE c.table_schema = current_schema()
      AND c.column_name LIKE ${SEALED_COLUMN_SUFFIX}
      AND c.data_type IN ('text', 'character varying')
      AND (
        c.table_name = ${TENANT_TABLE}
        OR EXISTS (
          SELECT 1 FROM information_schema.columns tc
          WHERE tc.table_schema = c.table_schema AND tc.table_name = c.table_name AND tc.column_name = ${TENANT_COLUMN}
        )
      )
    ORDER BY c.table_name, c.column_name
  `)
  return Array.from(rows).flatMap((row) => {
    const parsed = CandidateRow.safeParse(row)
    return parsed.success ? [parsed.data] : []
  })
}

function isRegistered(candidate: Candidate, descriptors: readonly SealedFieldFamilyDescriptor[]): boolean {
  return descriptors.some(
    (descriptor) => descriptor.table === candidate.table_name && descriptor.column === candidate.column_name,
  )
}

export async function unregisteredSealedColumns(
  tx: TenantTx,
  tenantId: string,
  targetVersion: number,
  descriptors: readonly SealedFieldFamilyDescriptor[],
): Promise<UnregisteredColumn[]> {
  const candidates = (await candidateColumns(tx)).filter((candidate) => !isRegistered(candidate, descriptors))
  const counted = await candidates.reduce<Promise<UnregisteredColumn[]>>(async (running, candidate) => {
    const found = await running
    const count = await countPending(
      tx,
      candidate.table_name,
      candidate.tenant_column,
      candidate.column_name,
      tenantId,
      targetVersion,
    )
    return count > 0 ? [...found, { table: candidate.table_name, column: candidate.column_name, count }] : found
  }, Promise.resolve([]))
  return counted
}
