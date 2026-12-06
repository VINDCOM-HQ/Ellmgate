import type { Timestamp } from "./generated/types.gen.js"

export function timestampMillis(stamp: Timestamp | undefined): number {
  if (stamp === undefined) return 0
  const millis = Date.parse(stamp)
  return Number.isNaN(millis) ? 0 : millis
}

export function timestampOf(millis: number): Timestamp {
  return new Date(millis).toISOString()
}

export function compareTimestamps(left: Timestamp, right: Timestamp): number {
  return timestampMillis(left) - timestampMillis(right)
}
