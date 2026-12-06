export interface AuditSignableRow {
  readonly tenantId: string
  readonly actorId: string
  readonly action: string
  readonly resource: string
  readonly resourceId?: string | null
  readonly details?: unknown
  readonly ipAddress?: string | null
}

export interface AuditRowSignature {
  readonly signature: string
  readonly signedAt: string
}

export type AuditRowSigner = (row: AuditSignableRow) => Promise<AuditRowSignature>

export class AuditSignerUnbound extends Error {
  constructor() {
    super("No audit row signer is bound; audit rows cannot be written")
    this.name = "AuditSignerUnbound"
  }
}

const binding: { signer: AuditRowSigner | null } = { signer: null }

export function bindAuditRowSigner(signer: AuditRowSigner): void {
  binding.signer = signer
}

export function unbindAuditRowSigner(): void {
  binding.signer = null
}

export async function signAuditRow<T extends AuditSignableRow>(row: T): Promise<T & AuditRowSignature> {
  const signer = binding.signer
  if (!signer) throw new AuditSignerUnbound()
  const signature = await signer(row)
  return { ...row, signature: signature.signature, signedAt: signature.signedAt }
}

export async function signAuditRows<T extends AuditSignableRow>(
  rows: readonly T[],
): Promise<Array<T & AuditRowSignature>> {
  return Promise.all(rows.map((row) => signAuditRow(row)))
}
