import z from "zod"

export namespace Page {
  export const Cursor = z.string().regex(/^[A-Za-z0-9_-]{1,512}$/)
  export type Cursor = z.infer<typeof Cursor>

  export type Limits = { readonly defaultLimit: number; readonly maxLimit: number }

  export function digits(fallback: number) {
    return z
      .string()
      .regex(/^[0-9]{1,6}$/)
      .optional()
      .transform((value) => (value === undefined ? fallback : Number(value)))
  }

  export function queryShape(limits: Limits) {
    return {
      cursor: Cursor.optional(),
      limit: digits(limits.defaultLimit).pipe(z.number().int().min(1).max(limits.maxLimit)),
    }
  }

  export type Query = { readonly cursor?: Cursor; readonly limit: number }

  export function list<T extends z.ZodType>(item: T) {
    return z.strictObject({ data: z.array(item), nextCursor: Cursor.nullable() })
  }

  export type List<T> = { readonly data: T[]; readonly nextCursor: Cursor | null }

  export type Key = readonly [string | number, string]

  export type Options<T> = { readonly kind: string; readonly key: (item: T) => Key }

  export type Paginate = <T>(items: readonly T[], page: Query, options: Options<T>) => List<T>
}
