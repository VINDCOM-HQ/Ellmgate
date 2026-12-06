import { describe, expect, it } from "bun:test"
import { z } from "zod"
import {
  CanonicalJsonError,
  canonicalJsonBytes,
  canonicalJsonDigest,
  canonicalJsonText,
  MAX_CANONICAL_DEPTH,
  McpToolDefinitionSchema,
  mcpToolDefinitionObject,
  mcpToolDescriptionObject,
  mcpToolDefinitionHash,
  mcpToolDescriptionHash,
  mcpToolLegacyDefinitionHash,
  mcpToolHashes,
  type JsonValue,
  type McpToolDefinition,
} from "./mcp-tool-hash"

const FIXTURE_PATH = `${import.meta.dir}/../../../sdk/contract/mcp-canonical-hash.fixture.json`

const REPLACEMENT = "\uFFFD"
const GRINNING = "\u{1F600}"
const NFC_CAFE = "caf\u00E9"
const NFD_CAFE = "cafe\u0301"

const CanonicalCaseSchema = z.object({
  id: z.string(),
  guards: z.string(),
  inputJson: z.string(),
  expectedCanonical: z.string(),
  expectedSha256: z.string().regex(/^[0-9a-f]{64}$/),
})

const ToolCaseSchema = z.object({
  id: z.string(),
  guards: z.string(),
  toolJson: z.string(),
  expectedDefinitionCanonical: z.string(),
  expectedDefinitionSha256: z.string().regex(/^[0-9a-f]{64}$/),
  expectedDescriptionCanonical: z.string(),
  expectedDescriptionSha256: z.string().regex(/^[0-9a-f]{64}$/),
})

const DivergenceCaseSchema = z.object({
  literal: z.string(),
  trigger: z.string(),
  serdeJsonBits: z.string().regex(/^[0-9a-f]{16}$/),
  correctIeee754Bits: z.string().regex(/^[0-9a-f]{16}$/),
})

const FixtureSchema = z.object({
  version: z.literal(1),
  rules: z.array(z.string()).min(1),
  knownDivergences: z.object({
    summary: z.string(),
    referenceParsers: z.string(),
    cases: z.array(DivergenceCaseSchema).min(1),
  }),
  canonicalJson: z.array(CanonicalCaseSchema).min(20),
  toolHashes: z.array(ToolCaseSchema).min(5),
})

const fixture = FixtureSchema.parse(await Bun.file(FIXTURE_PATH).json())

type ToolCase = z.infer<typeof ToolCaseSchema>

const toolCaseById = new Map(fixture.toolHashes.map((entry) => [entry.id, entry]))

function requireToolCase(id: string): ToolCase {
  const entry = toolCaseById.get(id)
  if (!entry) throw new Error(`fixture is missing tool case ${id}`)
  return entry
}

function parseJson(text: string): unknown {
  return JSON.parse(text)
}

describe("McpToolHash shared fixture - canonical JSON", () => {
  for (const entry of fixture.canonicalJson) {
    it(`${entry.id} - ${entry.guards}`, async () => {
      const value = parseJson(entry.inputJson)
      expect(canonicalJsonText(value)).toBe(entry.expectedCanonical)
      expect(await canonicalJsonDigest(value)).toBe(entry.expectedSha256)
    })
  }
})

describe("McpToolHash shared fixture - tool hashes", () => {
  for (const entry of fixture.toolHashes) {
    it(`${entry.id} - ${entry.guards}`, async () => {
      const tool = parseJson(entry.toolJson)
      const hashes = await mcpToolHashes(tool)
      expect(hashes.definitionHash).toBe(entry.expectedDefinitionSha256)
      expect(hashes.descriptionHash).toBe(entry.expectedDescriptionSha256)
      expect(await mcpToolDefinitionHash(tool)).toBe(entry.expectedDefinitionSha256)
      expect(await mcpToolDescriptionHash(tool)).toBe(entry.expectedDescriptionSha256)
    })
  }
})

describe("McpToolHash canonicalisation rules", () => {
  it("emits UTF-8 bytes whose SHA-256 is the digest", async () => {
    const bytes = canonicalJsonBytes({ a: 1 })
    expect(bytes).toBeInstanceOf(Uint8Array)
    expect(new TextDecoder().decode(bytes)).toBe('{"a":1}')
    const digest = await crypto.subtle.digest("SHA-256", bytes)
    const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")
    expect(await canonicalJsonDigest({ a: 1 })).toBe(hex)
  })

  it("sorts object keys on UTF-8 bytes, not UTF-16 code units", () => {
    const expected = `{"${REPLACEMENT}":1,"${GRINNING}":2}`
    expect(canonicalJsonText({ [REPLACEMENT]: 1, [GRINNING]: 2 })).toBe(expected)
    expect(canonicalJsonText({ [GRINNING]: 2, [REPLACEMENT]: 1 })).toBe(expected)
    expect([REPLACEMENT, GRINNING].sort()[0]).toBe(GRINNING)
  })

  it("does not use JavaScript own-key enumeration order", () => {
    expect(canonicalJsonText({ "10": 0, "9": 0, "2": 0 })).toBe('{"10":0,"2":0,"9":0}')
    expect(Object.keys({ "10": 0, "9": 0, "2": 0 })).toEqual(["2", "9", "10"])
  })

  it("applies no Unicode normalisation, so NFC and NFD are different documents", async () => {
    expect(NFC_CAFE.normalize("NFC")).toBe(NFD_CAFE.normalize("NFC"))
    const nfc = await canonicalJsonDigest({ [NFC_CAFE]: 1 })
    const nfd = await canonicalJsonDigest({ [NFD_CAFE]: 1 })
    expect(nfc).not.toBe(nfd)
    expect(canonicalJsonText({ [NFC_CAFE]: 1, [NFD_CAFE]: 2 })).toBe(`{"${NFD_CAFE}":2,"${NFC_CAFE}":1}`)
  })

  it("keeps empty object, empty array and null distinct", async () => {
    const digests = await Promise.all([canonicalJsonDigest({}), canonicalJsonDigest([]), canonicalJsonDigest(null)])
    expect(new Set(digests).size).toBe(3)
  })

  it("keeps a null-valued key distinct from an absent key", async () => {
    expect(await canonicalJsonDigest({ a: null })).not.toBe(await canonicalJsonDigest({}))
  })

  it("renders every number as an IEEE-754 double in ECMAScript shortest form", () => {
    expect(canonicalJsonText([1, 1.0, 1])).toBe("[1,1,1]")
    expect(canonicalJsonText([-0, 0])).toBe("[0,0]")
    expect(canonicalJsonText([1e21, 1e20, 1e-7, 1e-6])).toBe("[1e+21,100000000000000000000,1e-7,0.000001]")
    expect(canonicalJsonText([9007199254740992, 9007199254740993])).toBe("[9007199254740992,9007199254740992]")
  })

  it("preserves array order", () => {
    expect(canonicalJsonText([3, 1, 2])).toBe("[3,1,2]")
  })

  it("escapes only the JSON control set and leaves solidus, DEL and U+2028 literal", () => {
    expect(canonicalJsonText('a"b\\c/d')).toBe('"a\\"b\\\\c/d"')
    expect(canonicalJsonText("\b\t\n\f\r")).toBe('"\\b\\t\\n\\f\\r"')
    expect(canonicalJsonText("\u0000\u0001\u000B\u001F")).toBe('"\\u0000\\u0001\\u000b\\u001f"')
    expect(canonicalJsonText("\u007F\u2028\u2029\u0085")).toBe('"\u007F\u2028\u2029\u0085"')
  })

  it("hashes an own __proto__ key rather than dropping it", () => {
    const parsed = parseJson('{"__proto__":{"polluted":true},"a":5}')
    expect(canonicalJsonText(parsed)).toBe('{"__proto__":{"polluted":true},"a":5}')
  })

  it("keeps a key containing structural separators unambiguous", async () => {
    const digests = await Promise.all([
      canonicalJsonDigest({ "a:b": 1 }),
      canonicalJsonDigest({ "a,b": 1 }),
      canonicalJsonDigest({ a: { b: 1 } }),
      canonicalJsonDigest({ a: "b", b: 1 }),
    ])
    expect(new Set(digests).size).toBe(4)
  })
})

describe("McpToolHash rejects values outside the JSON domain", () => {
  it("rejects undefined", () => {
    expect(() => canonicalJsonText(undefined)).toThrow(CanonicalJsonError)
    expect(() => canonicalJsonText({ a: undefined })).toThrow(CanonicalJsonError)
    expect(() => canonicalJsonText([undefined])).toThrow(CanonicalJsonError)
  })

  it("rejects non-finite numbers", () => {
    expect(() => canonicalJsonText(Number.NaN)).toThrow(CanonicalJsonError)
    expect(() => canonicalJsonText(Number.POSITIVE_INFINITY)).toThrow(CanonicalJsonError)
    expect(() => canonicalJsonText(Number.NEGATIVE_INFINITY)).toThrow(CanonicalJsonError)
  })

  it("rejects bigint, function, symbol and Date values", () => {
    expect(() => canonicalJsonText(1n)).toThrow(CanonicalJsonError)
    expect(() => canonicalJsonText(() => 1)).toThrow(CanonicalJsonError)
    expect(() => canonicalJsonText(Symbol("x"))).toThrow(CanonicalJsonError)
    expect(() => canonicalJsonText(new Date(0))).toThrow(CanonicalJsonError)
  })

  it("rejects lone surrogates, which TextEncoder would otherwise replace with U+FFFD", () => {
    expect(() => canonicalJsonText("\uD800")).toThrow(CanonicalJsonError)
    expect(() => canonicalJsonText("\uDC00")).toThrow(CanonicalJsonError)
    expect(() => canonicalJsonText("a\uD800b")).toThrow(CanonicalJsonError)
    expect(() => canonicalJsonText({ "\uD800": 1 })).toThrow(CanonicalJsonError)
    expect(canonicalJsonText(GRINNING)).toBe(`"${GRINNING}"`)
    expect(new TextEncoder().encode("\uD800")).toEqual(new TextEncoder().encode(REPLACEMENT))
  })

  it("accepts nesting a real schema reaches and rejects nesting past the shared limit", () => {
    const nest = (levels: number): unknown => {
      let value: unknown = 1
      for (let index = 0; index < levels; index += 1) value = [value]
      return value
    }
    expect(MAX_CANONICAL_DEPTH).toBe(128)
    expect(() => canonicalJsonText(nest(120))).not.toThrow()
    expect(() => canonicalJsonText(nest(200))).toThrow(CanonicalJsonError)
  })

  it("rejects a tool definition whose shape is wrong", async () => {
    await expect(mcpToolDefinitionHash({ name: 1 })).rejects.toThrow()
    await expect(mcpToolDefinitionHash({ inputSchema: {}, requiresUserInteraction: false })).rejects.toThrow()
    await expect(mcpToolDefinitionHash(null)).rejects.toThrow()
  })
})

describe("McpToolHash two-hash split", () => {
  it("moves the definition hash when the description changes, so a reworded description is blocking drift", async () => {
    const base = requireToolCase("tool_full_definition")
    const variant = requireToolCase("tool_description_reworded")
    expect(variant.expectedDefinitionSha256).not.toBe(base.expectedDefinitionSha256)
    const hashes = await mcpToolHashes(parseJson(variant.toolJson))
    expect(hashes.definitionHash).not.toBe(base.expectedDefinitionSha256)
    expect(hashes.descriptionHash).not.toBe(base.expectedDescriptionSha256)
  })

  it("does not move the definition hash when only a title changes", async () => {
    const base = requireToolCase("tool_full_definition")
    for (const id of ["tool_title_changed", "tool_annotations_title_reworded"]) {
      const variant = requireToolCase(id)
      expect(variant.expectedDefinitionSha256).toBe(base.expectedDefinitionSha256)
      expect(variant.expectedDescriptionSha256).not.toBe(base.expectedDescriptionSha256)
      const hashes = await mcpToolHashes(parseJson(variant.toolJson))
      expect(hashes.definitionHash).toBe(base.expectedDefinitionSha256)
      expect(hashes.descriptionHash).not.toBe(base.expectedDescriptionSha256)
    }
  })

  it("moves the definition hash when an annotation, requiresUserInteraction or the input schema changes", async () => {
    const base = await mcpToolHashes(parseJson(requireToolCase("tool_full_definition").toolJson))
    for (const id of [
      "tool_annotation_flipped",
      "tool_requires_user_interaction_flipped",
      "tool_input_schema_property_added",
      "tool_annotations_unknown_field_added",
      "tool_annotations_with_object_model_key",
    ]) {
      const hashes = await mcpToolHashes(parseJson(requireToolCase(id).toolJson))
      expect(hashes.definitionHash).not.toBe(base.definitionHash)
      expect(hashes.descriptionHash).toBe(base.descriptionHash)
    }
  })

  it("routes annotations.title to the reviewable hash and every hint to the blocking hash", async () => {
    const base = await mcpToolHashes(parseJson(requireToolCase("tool_full_definition").toolJson))
    const reworded = await mcpToolHashes(parseJson(requireToolCase("tool_annotations_title_reworded").toolJson))
    expect(reworded.definitionHash).toBe(base.definitionHash)
    expect(reworded.descriptionHash).not.toBe(base.descriptionHash)

    const definition = mcpToolDefinitionObject(
      McpToolDefinitionSchema.parse(parseJson(requireToolCase("tool_full_definition").toolJson)),
    )
    expect(canonicalJsonText(definition)).toContain('"annotations":{"destructiveHint"')
    expect(canonicalJsonText(definition)).not.toContain("Create Issue")
    const description = mcpToolDescriptionObject(
      McpToolDefinitionSchema.parse(parseJson(requireToolCase("tool_full_definition").toolJson)),
    )
    expect(canonicalJsonText(description)).toContain('"annotationsTitle":"Create Issue"')
  })

  it("keeps every hint field injective in the blocking hash", async () => {
    const hints = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]
    const build = (annotations: JsonValue): McpToolDefinition => ({
      name: "t",
      inputSchema: {},
      requiresUserInteraction: false,
      annotations,
    })
    const baseAnnotations: Record<string, JsonValue> = {
      title: "Display",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    }
    const baseHash = await mcpToolDefinitionHash(build(baseAnnotations))
    const seen = new Set<string>([baseHash])
    for (const hint of hints) {
      const flipped = await mcpToolDefinitionHash(build({ ...baseAnnotations, [hint]: true }))
      expect(flipped).not.toBe(baseHash)
      seen.add(flipped)
      const removed = await mcpToolDefinitionHash(
        build(Object.fromEntries(Object.entries(baseAnnotations).filter(([key]) => key !== hint))),
      )
      expect(removed).not.toBe(baseHash)
      seen.add(removed)
    }
    expect(seen.size).toBe(1 + hints.length * 2)
  })

  it("does not let a hint be smuggled through a non-string annotations title", async () => {
    const smuggled = await mcpToolHashes(parseJson(requireToolCase("tool_annotations_title_is_not_a_string").toolJson))
    const base = await mcpToolHashes(parseJson(requireToolCase("tool_full_definition").toolJson))
    expect(smuggled.definitionHash).not.toBe(base.definitionHash)
    const definition = mcpToolDefinitionObject(
      McpToolDefinitionSchema.parse(parseJson(requireToolCase("tool_annotations_title_is_not_a_string").toolJson)),
    )
    expect(canonicalJsonText(definition)).toContain('"title":{"readOnlyHint":true}')
  })

  it("collapses an annotations object carrying only a title to an empty hint set", async () => {
    const onlyTitle = await mcpToolHashes(parseJson(requireToolCase("tool_annotations_only_a_title").toolJson))
    const empty = await mcpToolHashes(parseJson(requireToolCase("tool_annotations_empty_object").toolJson))
    expect(onlyTitle.definitionHash).toBe(empty.definitionHash)
    expect(onlyTitle.descriptionHash).not.toBe(empty.descriptionHash)
    const minimal = await mcpToolHashes(parseJson(requireToolCase("tool_minimal_definition").toolJson))
    expect(onlyTitle.definitionHash).not.toBe(minimal.definitionHash)
  })

  it("treats an explicitly null optional field as absent", async () => {
    const absent = await mcpToolHashes(parseJson(requireToolCase("tool_output_schema_absent").toolJson))
    const explicitNull = await mcpToolHashes(parseJson(requireToolCase("tool_output_schema_explicit_null").toolJson))
    expect(explicitNull.definitionHash).toBe(absent.definitionHash)
  })

  it("keeps an empty annotations object distinct from other annotation values", async () => {
    const empty = await mcpToolHashes(parseJson(requireToolCase("tool_annotations_empty_object").toolJson))
    const full = await mcpToolHashes(parseJson(requireToolCase("tool_full_definition").toolJson))
    expect(empty.definitionHash).not.toBe(full.definitionHash)
  })

  it("is stable across source key order in the input schema", async () => {
    const ordered: McpToolDefinition = {
      name: "t",
      inputSchema: { a: 1, b: { c: 2, d: 3 } },
      requiresUserInteraction: false,
    }
    const shuffled: McpToolDefinition = {
      requiresUserInteraction: false,
      inputSchema: { b: { d: 3, c: 2 }, a: 1 },
      name: "t",
    }
    expect(await mcpToolDefinitionHash(ordered)).toBe(await mcpToolDefinitionHash(shuffled))
  })

  it("includes the description in the definition hash and leaves the title out", async () => {
    const titled: McpToolDefinition = { name: "t", title: "T", inputSchema: {}, requiresUserInteraction: false }
    const described: McpToolDefinition = { ...titled, description: "D" }
    const bare: McpToolDefinition = { name: "t", inputSchema: {}, requiresUserInteraction: false }
    expect(await mcpToolDefinitionHash(titled)).toBe(await mcpToolDefinitionHash(bare))
    expect(await mcpToolDefinitionHash(described)).not.toBe(await mcpToolDefinitionHash(titled))
    expect(canonicalJsonText(mcpToolDefinitionObject(described))).toContain('"description":"D"')
    expect(await mcpToolDescriptionHash(described)).not.toBe(await mcpToolDescriptionHash(bare))
  })

  it("keeps the earlier definition hash, without the description, for re-pinning approvals made before it", async () => {
    const described: McpToolDefinition = { name: "t", description: "D", inputSchema: {}, requiresUserInteraction: false }
    const bare: McpToolDefinition = { name: "t", inputSchema: {}, requiresUserInteraction: false }
    expect(await mcpToolLegacyDefinitionHash(described)).toBe(await mcpToolLegacyDefinitionHash(bare))
    expect(await mcpToolLegacyDefinitionHash(bare)).toBe(await mcpToolDefinitionHash(bare))
  })
})

function doubleBits(value: number): string {
  const view = new DataView(new ArrayBuffer(8))
  view.setFloat64(0, value)
  return view.getBigUint64(0).toString(16).padStart(16, "0")
}

describe("McpToolHash known cross-language parser divergence", () => {
  for (const entry of fixture.knownDivergences.cases) {
    it(`JSON.parse is the reference for ${entry.literal} (${entry.trigger})`, () => {
      const parsed = JSON.parse(entry.literal)
      expect(typeof parsed).toBe("number")
      expect(doubleBits(parsed)).toBe(entry.correctIeee754Bits)
      expect(entry.serdeJsonBits).not.toBe(entry.correctIeee754Bits)
    })
  }

  it("records that the gap is in the JSON parser, not in canonicalisation", async () => {
    for (const entry of fixture.knownDivergences.cases) {
      const correct: number = JSON.parse(entry.literal)
      expect(canonicalJsonText(correct)).toBe(String(correct))
      expect(await canonicalJsonDigest(correct)).toMatch(/^[0-9a-f]{64}$/)
    }
  })
})

describe("McpToolHash cross-language digest dump", () => {
  it("writes every fixture digest when ELLMGATE_HASH_DUMP is set", async () => {
    const target = process.env.ELLMGATE_HASH_DUMP
    if (!target) return
    const lines: string[] = []
    for (const entry of fixture.canonicalJson) {
      lines.push(`canonical\t${entry.id}\t${await canonicalJsonDigest(parseJson(entry.inputJson))}`)
    }
    for (const entry of fixture.toolHashes) {
      const hashes = await mcpToolHashes(parseJson(entry.toolJson))
      lines.push(`definition\t${entry.id}\t${hashes.definitionHash}`)
      lines.push(`description\t${entry.id}\t${hashes.descriptionHash}`)
    }
    await Bun.write(target, `${lines.join("\n")}\n`)
    expect(lines.length).toBeGreaterThan(40)
  })
})
