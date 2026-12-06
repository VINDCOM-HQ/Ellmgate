import { z } from "zod"

export namespace SealedFieldFamilies {
  export const IDENTIFIER_PATTERN = /^[a-z][a-z0-9_]{0,62}$/
  export const FAMILY_PATTERN = /^[a-z][a-z0-9_]{0,62}\.[a-z][a-z0-9_]{0,62}$/
  export const MAX_CONTEXT_COLUMNS = 8

  const Identifier = z.string().regex(IDENTIFIER_PATTERN)

  export const Envelope = z.enum(["ek1", "ek2"])
  export type Envelope = z.infer<typeof Envelope>

  export type RowContext = Readonly<Record<string, string | null>>

  export const Shape = z.strictObject({
    family: z.string().regex(FAMILY_PATTERN),
    table: Identifier,
    idColumn: Identifier,
    tenantColumn: Identifier,
    column: Identifier,
    envelope: Envelope,
    contextColumns: z.array(Identifier).max(MAX_CONTEXT_COLUMNS),
  })
  export type Shape = z.infer<typeof Shape>

  export type Descriptor = Shape & {
    readonly aad: ((row: RowContext) => Uint8Array) | null
  }

  export type ConsoleModule = {
    readonly families: readonly Descriptor[]
  }
}
