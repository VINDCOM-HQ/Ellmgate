import { describe, expect, it } from "bun:test"
import { join } from "node:path"
import { findRawRecursiveRemovals } from "@vindcom/platform-core/testing/recursive-remove-scan"

const ADMIN_CONSOLE_ROOT = join(import.meta.dir, "..")
const SOURCE_SCAN_TIMEOUT_MS = 60_000

describe("admin console recursive removals", () => {
  it(
    "delete test directories only through the scratch directory helper",
    () => {
      const hits = findRawRecursiveRemovals(ADMIN_CONSOLE_ROOT)
      expect(hits.map((hit) => `${hit.file}:${hit.line}`)).toEqual([])
    },
    SOURCE_SCAN_TIMEOUT_MS,
  )
})
