import { describe, it, expect } from "bun:test"
import { isEnvelope, isEnvelopeV2, encryptWithDek, encryptWithDekAad, decryptWithDekAad } from "./envelope"
import {
  encodeSealedFieldAad,
  encodeSealedFieldContextAad,
  openUserField,
  sealUserField,
  SealedFieldAadMapSchema,
  SealedFieldContextSchema,
  type SealedFieldAadMap,
  type SealedFieldContext,
} from "./sealed-fields"

const DEK_A = "a1b2c3d4e5f6070809101112131415161718192021222324252627282930313f"
const DEK_B = "ffeeddccbbaa99887766554433221100112233445566778899aabbccddeeff00"

const ROW_ALICE: SealedFieldContext = {
  tenant: "acme",
  mcpServer: "github",
  user: "alice",
  purpose: "oauth_access_token",
}

const ROW_BOB: SealedFieldContext = {
  tenant: "acme",
  mcpServer: "github",
  user: "bob",
  purpose: "oauth_access_token",
}

const LEGACY_ROW_ALICE: SealedFieldAadMap = {
  tenant: "acme",
  mcp_server: "github",
  user: "alice",
  purpose: "oauth_access_token",
}

const GOLDEN_ROW_ALICE_AAD_HEX =
  "656c6c6d676174653a7365616c65642d6669656c643a7631000000040000000a6d63705f7365727665720000000667697468756200000007707572706f7365000000126f617574685f6163636573735f746f6b656e0000000674656e616e740000000461636d65000000047573657200000005616c696365"

type Equals<A, B> = (<G>() => G extends A ? 1 : 2) extends <G>() => G extends B ? 1 : 2 ? true : false
type Expect<T extends true> = T

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
}

describe("sealUserField / openUserField — AAD identity binding", () => {
  it("round-trips under the correct AAD context", async () => {
    const sealed = await sealUserField({ token: "ghp_alice_secret" }, DEK_A, ROW_ALICE)
    expect(isEnvelopeV2(sealed)).toBe(true)
    expect(sealed.includes("ghp_alice_secret")).toBe(false)
    const opened = await openUserField<{ token: string }>(sealed, DEK_A, ROW_ALICE)
    expect(opened.token).toBe("ghp_alice_secret")
  })

  it("fails when the tenant differs", async () => {
    const sealed = await sealUserField({ token: "ghp_alice_secret" }, DEK_A, ROW_ALICE)
    await expect(openUserField(sealed, DEK_A, { ...ROW_ALICE, tenant: "evilcorp" })).rejects.toThrow()
  })

  it("fails when the user differs", async () => {
    const sealed = await sealUserField({ token: "ghp_alice_secret" }, DEK_A, ROW_ALICE)
    await expect(openUserField(sealed, DEK_A, { ...ROW_ALICE, user: "bob" })).rejects.toThrow()
  })

  it("fails when the mcpServer differs", async () => {
    const sealed = await sealUserField({ token: "ghp_alice_secret" }, DEK_A, ROW_ALICE)
    await expect(openUserField(sealed, DEK_A, { ...ROW_ALICE, mcpServer: "gitlab" })).rejects.toThrow()
  })

  it("fails when the purpose differs", async () => {
    const sealed = await sealUserField({ token: "ghp_alice_secret" }, DEK_A, ROW_ALICE)
    await expect(openUserField(sealed, DEK_A, { ...ROW_ALICE, purpose: "oauth_refresh_token" })).rejects.toThrow()
  })

  it("fails when ciphertext is moved from one valid row onto another valid row", async () => {
    const aliceSealed = await sealUserField({ token: "ghp_alice_secret" }, DEK_A, ROW_ALICE)
    const bobSealed = await sealUserField({ token: "ghp_bob_secret" }, DEK_A, ROW_BOB)

    await expect(openUserField(aliceSealed, DEK_A, ROW_BOB)).rejects.toThrow()
    await expect(openUserField(bobSealed, DEK_A, ROW_ALICE)).rejects.toThrow()

    expect((await openUserField<{ token: string }>(aliceSealed, DEK_A, ROW_ALICE)).token).toBe("ghp_alice_secret")
    expect((await openUserField<{ token: string }>(bobSealed, DEK_A, ROW_BOB)).token).toBe("ghp_bob_secret")
  })

  it("reports a mismatched context as an authentication failure, never as altered plaintext", async () => {
    const sealed = await sealUserField({ token: "ghp_alice_secret" }, DEK_A, ROW_ALICE)
    let thrown: unknown
    let returned: unknown
    try {
      returned = await openUserField(sealed, DEK_A, ROW_BOB)
    } catch (error) {
      thrown = error
    }
    expect(returned).toBeUndefined()
    expect(thrown).toBeInstanceOf(Error)
    expect(String((thrown as Error).message)).toMatch(/authentication/i)
  })

  it("fails under a different tenant DEK even with the correct context", async () => {
    const sealed = await sealUserField({ token: "ghp_alice_secret" }, DEK_A, ROW_ALICE)
    await expect(openUserField(sealed, DEK_B, ROW_ALICE)).rejects.toThrow()
  })

  it("produces distinct ciphertext for identical value and context", async () => {
    const a = await sealUserField({ token: "same" }, DEK_A, ROW_ALICE)
    const b = await sealUserField({ token: "same" }, DEK_A, ROW_ALICE)
    expect(a).not.toBe(b)
  })
})

describe("sealed fields are never mistaken for v1 envelopes", () => {
  it("emits v2-tagged ciphertext only", async () => {
    const sealed = await sealUserField({ token: "t" }, DEK_A, ROW_ALICE)
    expect(isEnvelopeV2(sealed)).toBe(true)
    expect(isEnvelope(sealed)).toBe(false)
  })

  it("refuses to open a v1 envelope blob", async () => {
    const v1 = await encryptWithDek({ token: "t" }, DEK_A)
    await expect(openUserField(v1, DEK_A, ROW_ALICE)).rejects.toThrow(/envelope/i)
  })
})

describe("AAD context is a fixed shape, not an open map", () => {
  it("declares exactly three required parameters on both functions", () => {
    const sealArity: Expect<Equals<Parameters<typeof sealUserField>["length"], 3>> = true
    const openArity: Expect<Equals<Parameters<typeof openUserField>["length"], 3>> = true
    expect(sealArity).toBe(true)
    expect(openArity).toBe(true)
    expect(sealUserField.length).toBe(3)
    expect(openUserField.length).toBe(3)
  })

  it("types the third parameter of both functions as the fixed context", () => {
    const sealContext: Expect<Equals<Parameters<typeof sealUserField>[2], SealedFieldContext>> = true
    const openContext: Expect<Equals<Parameters<typeof openUserField>[2], SealedFieldContext>> = true
    expect(sealContext).toBe(true)
    expect(openContext).toBe(true)
  })

  it("requires exactly the four identity fields, none of them optional", () => {
    const keys: Expect<Equals<keyof SealedFieldContext, "tenant" | "mcpServer" | "user" | "purpose">> = true
    const emptyIsNotAssignable: Expect<Equals<Record<never, never> extends SealedFieldContext ? true : false, false>> =
      true
    expect(keys).toBe(true)
    expect(emptyIsNotAssignable).toBe(true)
  })

  it("does not let an explicit value type argument widen the context away", () => {
    const stillFixed: Expect<Equals<Parameters<typeof openUserField<{ token: string }>>[2], SealedFieldContext>> = true
    expect(stillFixed).toBe(true)
  })

  it("rejects an empty context object at runtime", async () => {
    const empty = {} as SealedFieldContext
    await expect(sealUserField({ token: "t" }, DEK_A, empty)).rejects.toThrow(/context/i)
    await expect(openUserField("ek2:AAAA", DEK_A, empty)).rejects.toThrow(/context/i)
    expect(() => encodeSealedFieldContextAad(empty)).toThrow(/context/i)
  })

  it("rejects a context missing a single identity field at runtime", async () => {
    const { user: _omitted, ...missingUser } = ROW_ALICE
    const partial = missingUser as SealedFieldContext
    await expect(sealUserField({ token: "t" }, DEK_A, partial)).rejects.toThrow(/context/i)
    await expect(openUserField("ek2:AAAA", DEK_A, partial)).rejects.toThrow(/context/i)
  })

  it("rejects a context with an empty value so a missing field cannot degrade to a blank binding", async () => {
    const blankUser: SealedFieldContext = { ...ROW_ALICE, user: "" }
    await expect(sealUserField({ token: "t" }, DEK_A, blankUser)).rejects.toThrow(/context/i)
    expect(() => encodeSealedFieldContextAad(blankUser)).toThrow(/context/i)
  })

  it("rejects a context whose values are not strings at runtime", () => {
    const notStrings = { ...ROW_ALICE, tenant: 42 } as unknown as SealedFieldContext
    expect(() => encodeSealedFieldContextAad(notStrings)).toThrow(/context/i)
    expect(SealedFieldContextSchema.safeParse(notStrings).success).toBe(false)
  })

  it("rejects an unknown extra field rather than silently ignoring it", () => {
    const extra = { ...ROW_ALICE, department: "engineering" } as SealedFieldContext
    expect(() => encodeSealedFieldContextAad(extra)).toThrow(/context/i)
    expect(SealedFieldContextSchema.safeParse(extra).success).toBe(false)
  })
})

describe("canonical AAD encoding is unchanged by the fixed context type", () => {
  it("matches the byte-for-byte golden vector captured before the change", () => {
    expect(hex(encodeSealedFieldContextAad(ROW_ALICE))).toBe(GOLDEN_ROW_ALICE_AAD_HEX)
  })

  it("encodes the fixed context to the same bytes as the legacy open-map context", () => {
    expect(hex(encodeSealedFieldContextAad(ROW_ALICE))).toBe(hex(encodeSealedFieldAad(LEGACY_ROW_ALICE)))
  })

  it("opens a value sealed under the legacy open-map encoding", async () => {
    const sealedUnderOldEncoding = await encryptWithDekAad(
      { token: "ghp_alice_secret" },
      DEK_A,
      encodeSealedFieldAad(LEGACY_ROW_ALICE),
    )
    const opened = await openUserField<{ token: string }>(sealedUnderOldEncoding, DEK_A, ROW_ALICE)
    expect(opened.token).toBe("ghp_alice_secret")
  })

  it("still refuses a legacy-sealed value opened under a different identity", async () => {
    const sealedUnderOldEncoding = await encryptWithDekAad(
      { token: "ghp_alice_secret" },
      DEK_A,
      encodeSealedFieldAad(LEGACY_ROW_ALICE),
    )
    await expect(openUserField(sealedUnderOldEncoding, DEK_A, ROW_BOB)).rejects.toThrow()
  })

  it("seals under the fixed context and opens under the legacy open-map encoding", async () => {
    const sealed = await sealUserField({ token: "ghp_alice_secret" }, DEK_A, ROW_ALICE)
    const opened = await decryptWithDekAad<{ token: string }>(sealed, DEK_A, encodeSealedFieldAad(LEGACY_ROW_ALICE))
    expect(opened.token).toBe("ghp_alice_secret")
  })
})

describe("canonical AAD encoding", () => {
  it("gives different bytes to the two separator-collision contexts", () => {
    const left = encodeSealedFieldAad({ a: "b|c", b: "d" })
    const right = encodeSealedFieldAad({ a: "b", b: "c|d" })
    expect(hex(left)).not.toBe(hex(right))
  })

  it("keeps those two contexts cryptographically distinct end to end", async () => {
    const sealed = await encryptWithDekAad({ token: "t" }, DEK_A, encodeSealedFieldAad({ a: "b|c", b: "d" }))
    const aad = encodeSealedFieldAad({ a: "b", b: "c|d" })
    await expect(decryptWithDekAad(sealed, DEK_A, aad)).rejects.toThrow()
  })

  it("is independent of JavaScript key insertion order", () => {
    const forward = encodeSealedFieldAad({ tenant: "acme", user: "alice", purpose: "p" })
    const reverse = encodeSealedFieldAad({ purpose: "p", user: "alice", tenant: "acme" })
    expect(hex(forward)).toBe(hex(reverse))
  })

  it("survives an insertion-order swap end to end", async () => {
    const sealed = await sealUserField({ token: "t" }, DEK_A, {
      tenant: "acme",
      mcpServer: "github",
      user: "alice",
      purpose: "oauth_access_token",
    })
    const opened = await openUserField<{ token: string }>(sealed, DEK_A, {
      purpose: "oauth_access_token",
      user: "alice",
      mcpServer: "github",
      tenant: "acme",
    })
    expect(opened.token).toBe("t")
  })

  it("distinguishes a key/value boundary shift", () => {
    const left = encodeSealedFieldAad({ ab: "c", d: "e" })
    const right = encodeSealedFieldAad({ a: "bc", d: "e" })
    expect(hex(left)).not.toBe(hex(right))
  })

  it("distinguishes a concatenated field from two separate fields", () => {
    const joined = encodeSealedFieldAad({ tenantuser: "acmealice" })
    const split = encodeSealedFieldAad({ tenant: "acme", user: "alice" })
    expect(hex(joined)).not.toBe(hex(split))
  })

  it("distinguishes contexts that differ only in field count", () => {
    const two = encodeSealedFieldAad({ tenant: "acme", user: "alice" })
    const three = encodeSealedFieldAad({ tenant: "acme", user: "alice", purpose: "p" })
    expect(hex(two)).not.toBe(hex(three))
  })

  it("is not confusable across values containing the length-prefix bytes", () => {
    const left = encodeSealedFieldAad({ a: "\u0000\u0000\u0000\u0001b", b: "c" })
    const right = encodeSealedFieldAad({ a: "\u0000\u0000\u0000\u0001", b: "bc" })
    expect(hex(left)).not.toBe(hex(right))
  })

  it("is deterministic across repeated calls", () => {
    expect(hex(encodeSealedFieldAad(LEGACY_ROW_ALICE))).toBe(hex(encodeSealedFieldAad(LEGACY_ROW_ALICE)))
  })

  it("orders multi-byte keys deterministically", () => {
    const forward = encodeSealedFieldAad({ ü: "1", z: "2" })
    const reverse = encodeSealedFieldAad({ z: "2", ü: "1" })
    expect(hex(forward)).toBe(hex(reverse))
  })

  it("begins with a domain-separation label", () => {
    const bytes = encodeSealedFieldContextAad(ROW_ALICE)
    const label = new TextDecoder().decode(bytes.slice(0, "ellmgate:sealed-field:v1".length))
    expect(label).toBe("ellmgate:sealed-field:v1")
  })

  it("produces a non-empty binding for every accepted context", () => {
    expect(encodeSealedFieldAad({ a: "b" }).length).toBeGreaterThan(0)
  })

  it("rejects an empty open map at runtime", () => {
    const empty = {} as SealedFieldAadMap
    expect(() => encodeSealedFieldAad(empty)).toThrow(/context/i)
    expect(SealedFieldAadMapSchema.safeParse(empty).success).toBe(false)
  })

  it("rejects an open map with an empty key", () => {
    expect(() => encodeSealedFieldAad({ "": "value" })).toThrow()
  })

  it("rejects an open map with an empty value", () => {
    expect(() => encodeSealedFieldAad({ tenant: "acme", user: "" })).toThrow()
  })

  it("rejects an open map whose values are not strings", () => {
    const notStrings = { tenant: 42 } as unknown as SealedFieldAadMap
    expect(() => encodeSealedFieldAad(notStrings)).toThrow()
    expect(SealedFieldAadMapSchema.safeParse(notStrings).success).toBe(false)
  })
})
