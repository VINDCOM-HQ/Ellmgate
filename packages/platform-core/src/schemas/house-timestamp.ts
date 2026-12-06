import z from "zod"

export namespace HouseTimestamp {
  export const Schema = z.iso.datetime()
  export type Value = z.infer<typeof Schema>

  export const FIELD_NAME = /(At|Until|Since)$/

  export function of(value: Date | number): Value {
    return new Date(value).toISOString()
  }

  export function millis(value: Value): number {
    return Date.parse(value)
  }

  export function normalise(value: unknown): unknown {
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? value : value.toISOString()
    if (typeof value !== "string") return value
    const parsed = Date.parse(value)
    return Number.isNaN(parsed) ? value : new Date(parsed).toISOString()
  }
}
