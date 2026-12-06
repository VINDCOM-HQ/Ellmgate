import { afterAll, describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { createScratchDirSync, removeScratchDirSync } from "../src/testing/scratch-dir"
import { ConfigSignature } from "../src/security/config-signature"

const FIXTURES = path.join(import.meta.dir, "..", "..", "gateway", "src", "trusted_issuers", "fixtures")
const GENERATOR = path.join(FIXTURES, "generator", "gen-gateway-trust-vectors.mjs")
const COMMITTED = path.join(FIXTURES, "gateway-trust-vectors.json")
const OUTPUT_DIR = createScratchDirSync("ellmgate-gateway-trust-fixtures")
const OUTPUT = path.join(OUTPUT_DIR.path, "gateway-trust-vectors.json")

afterAll(() => removeScratchDirSync(OUTPUT_DIR))

function envelopeTyp(header: string): unknown {
  const [encoded] = header.split(".")
  return JSON.parse(Buffer.from(encoded ?? "", "base64url").toString("utf8")).typ
}

describe("gateway trust fixture generator", () => {
  const run = Bun.spawnSync([process.execPath, GENERATOR, OUTPUT])

  test("runs to completion", () => {
    expect(new TextDecoder().decode(run.stderr)).toBe("")
    expect(run.exitCode).toBe(0)
  })

  test("reproduces the committed vectors", () => {
    expect(JSON.parse(readFileSync(OUTPUT, "utf8"))).toEqual(JSON.parse(readFileSync(COMMITTED, "utf8")))
  })

  test("labels the trust document with the snake_case gateway_trust type", () => {
    const vectors = JSON.parse(readFileSync(COMMITTED, "utf8"))
    expect(envelopeTyp(vectors.headers.signedByK1)).toBe("gateway_trust")
    expect(envelopeTyp(vectors.headers.signedByRotatedK2)).toBe("gateway_trust")
    expect(ConfigSignature.Typ.safeParse("gateway-trust").success).toBe(false)
  })
})
