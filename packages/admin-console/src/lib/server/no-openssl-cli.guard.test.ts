import { describe, expect, it } from "bun:test"
import { join } from "node:path"
import { findOpensslCliSpawns } from "@vindcom/platform-core/testing/openssl-cli-scan"

describe("admin console spawns no openssl CLI", () => {
  it("generates test PKI in-process rather than through the openssl binary", () => {
    expect(findOpensslCliSpawns(join(import.meta.dir, "..", "..", ".."))).toEqual([])
  })
})
