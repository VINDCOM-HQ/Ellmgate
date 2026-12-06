import { z } from "zod"

export type Page<T> = { data: T[]; nextCursor: string | null }

export function dataOf<T>(schema: z.ZodType<T>): z.ZodType<{ data: T }> {
  return z.object({ data: schema })
}

export function listOf<S extends z.ZodType>(schema: S): z.ZodType<{ data: z.output<S>[] }> {
  return z.object({ data: z.array(schema) })
}

export function pageOf<S extends z.ZodType>(schema: S): z.ZodType<Page<z.output<S>>> {
  return z.object({ data: z.array(schema), nextCursor: z.string().min(1).nullable() })
}
