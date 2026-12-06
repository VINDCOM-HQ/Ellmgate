import { afterEach, beforeEach, describe, it, expect, mock, spyOn } from "bun:test"
import { createHash } from "node:crypto"
import * as argon2 from "@node-rs/argon2"

const realHash = argon2.hash
const realVerify = argon2.verify
const verifiedInputs: string[] = []
const hashedInputs: string[] = []

mock.module("@node-rs/argon2", () => ({
  ...argon2,
  hash: async (password: string, options?: argon2.Options) => {
    hashedInputs.push(password)
    return realHash(password, options)
  },
  verify: async (hashed: string, password: string, options?: argon2.Options) => {
    verifiedInputs.push(password)
    return realVerify(hashed, password, options)
  },
}))

const { LocalAuth } = await import("./local-auth")

function nonRepeating(length: number): string {
  return Array.from({ length }, (_, index) => String.fromCharCode(33 + ((index * 7) % 90))).join("")
}

const TWELVE_EMOJI = "🦘🐨🦉🐍🦈🐊🌏🔥⛵🎯🧭🪃"

describe("LocalAuth.passwordPolicyError in PCI mode", () => {
  it("rejects a letters-only password such as abcdefghijkl", async () => {
    expect(await LocalAuth.passwordPolicyError("abcdefghijkl", { pciMode: true })).toMatch(/letter and one digit/i)
  })

  it("rejects a digits-only password", async () => {
    expect(await LocalAuth.passwordPolicyError("839201746518", { pciMode: true })).toMatch(/letter and one digit/i)
  })

  it("accepts letters and digits together", async () => {
    expect(await LocalAuth.passwordPolicyError("quartz9walrus7ember", { pciMode: true })).toBeNull()
  })

  it("does not add the composition rule outside PCI mode", async () => {
    expect(await LocalAuth.passwordPolicyError("quartzwalrusember")).toBeNull()
  })
})

describe("LocalAuth.passwordPolicyError", () => {
  it("rejects empty / non-string", async () => {
    expect(await LocalAuth.passwordPolicyError("")).toMatch(/required/i)
    expect(await LocalAuth.passwordPolicyError(undefined)).toMatch(/required/i)
    expect(await LocalAuth.passwordPolicyError(12345 as unknown)).toMatch(/required/i)
  })

  it("rejects under 12 chars", async () => {
    expect(await LocalAuth.passwordPolicyError("short")).toMatch(/at least 12/i)
    expect(await LocalAuth.passwordPolicyError(nonRepeating(11))).toMatch(/at least 12/i)
  })

  it("rejects over 128 chars", async () => {
    expect(await LocalAuth.passwordPolicyError(nonRepeating(129))).toMatch(/at most 128/i)
  })

  it("accepts a 12-128 char password", async () => {
    expect(await LocalAuth.passwordPolicyError("violet kettle harbour 47")).toBeNull()
    expect(await LocalAuth.passwordPolicyError("correct horse battery staple")).toMatch(/too common/i)
    expect(await LocalAuth.passwordPolicyError(nonRepeating(12))).toBeNull()
    expect(await LocalAuth.passwordPolicyError(nonRepeating(128))).toBeNull()
  })

  it("counts code points, not UTF-16 units, so 12 emoji meet the minimum and 11 do not", async () => {
    expect(TWELVE_EMOJI.length).toBeGreaterThan(12)
    expect(await LocalAuth.passwordPolicyError(TWELVE_EMOJI)).toBeNull()
    expect(await LocalAuth.passwordPolicyError(Array.from(TWELVE_EMOJI).slice(0, 11).join(""))).toMatch(/at least 12/i)
  })

  it("counts length after NFC normalisation, so a decomposed accent counts once", async () => {
    const decomposed = "Kettle-he\u0301tez"
    expect(Array.from(decomposed)).toHaveLength(13)
    expect(Array.from(decomposed.normalize("NFC"))).toHaveLength(12)
    expect(await LocalAuth.passwordPolicyError(decomposed)).toBeNull()
    const shortDecomposed = "Kettle-he\u0301te"
    expect(Array.from(shortDecomposed)).toHaveLength(12)
    expect(await LocalAuth.passwordPolicyError(shortDecomposed)).toMatch(/at least 12/i)
  })

  it("counts a ligature as one character, because NFC keeps it", async () => {
    const ligatures = `${String.fromCodePoint(0xfb03)}Ab3$${String.fromCodePoint(0xfb04)}Zq`
    expect(Array.from(ligatures.normalize("NFC"))).toHaveLength(8)
    expect(await LocalAuth.passwordPolicyError(ligatures)).toMatch(/at least 12/i)
  })

  it("allows 128 astral code points even though they are 256 UTF-16 units", async () => {
    const astral = Array.from({ length: 128 }, (_, index) => String.fromCodePoint(0x1f400 + index)).join("")
    expect(astral.length).toBe(256)
    expect(await LocalAuth.passwordPolicyError(astral)).toBeNull()
    expect(await LocalAuth.passwordPolicyError(astral + String.fromCodePoint(0x1f500))).toMatch(/at most 128/i)
  })

  it("applies the common/compromised password screen on every path that sets a password", async () => {
    expect(await LocalAuth.passwordPolicyError("password1234")).toMatch(/too common/i)
    expect(await LocalAuth.passwordPolicyError("aaaaaaaaaaaa")).toMatch(/too common/i)
  })

  it("screens the NFC form, so a decomposed variant of a common password is refused", async () => {
    expect(await LocalAuth.passwordPolicyError("passwo\u0301rd1234".normalize("NFD"))).toBe(
      await LocalAuth.passwordPolicyError("passw\u00f3rd1234"),
    )
  })

  it("treats a full-width password as a different password from its ASCII form under NFC", async () => {
    const fullWidth = Array.from("password1234", (char) => String.fromCodePoint(char.codePointAt(0)! + 0xfee0)).join("")
    expect(fullWidth.normalize("NFC")).toBe(fullWidth)
    expect(await LocalAuth.passwordPolicyError(fullWidth)).toBeNull()
  })

  it("refuses a password containing the account email when the email is known", async () => {
    expect(await LocalAuth.passwordPolicyError("jane.doe@corp.example!9", { email: "jane.doe@corp.example" })).toMatch(
      /email/i,
    )
    expect(
      await LocalAuth.passwordPolicyError("violet kettle harbour 47", { email: "jane.doe@corp.example" }),
    ).toBeNull()
  })
})

describe("LocalAuth.newPasswordSchema", () => {
  it("accepts 12 to 128 code points and rejects anything outside", () => {
    expect(LocalAuth.newPasswordSchema.safeParse(TWELVE_EMOJI).success).toBe(true)
    expect(LocalAuth.newPasswordSchema.safeParse(nonRepeating(11)).success).toBe(false)
    expect(LocalAuth.newPasswordSchema.safeParse(nonRepeating(129)).success).toBe(false)
    expect(LocalAuth.newPasswordSchema.safeParse(123).success).toBe(false)
  })

  it("bounds raw input so a pathological string is refused before any work", () => {
    const oversized = "x".repeat(LocalAuth.MAX_PASSWORD_INPUT_LENGTH + 1)
    expect(LocalAuth.newPasswordSchema.safeParse(oversized).success).toBe(false)
  })
})

const COMPOSED = "caf\u00e9-violet-kettle-47"
const DECOMPOSED = "cafe\u0301-violet-kettle-47"
const FULL_WIDTH = Array.from("Harbour-47-kettle", (char) =>
  char === "-" ? "\uff0d" : String.fromCodePoint(char.codePointAt(0)! + 0xfee0),
).join("")
const LIGATURE = "\ufb01ve-violet-kettle-47"

type LocalAuthStored = Parameters<typeof LocalAuth.matchPassword>[0]

const PLAIN = "Harbour-47-kettle"

describe("LocalAuth.hashPassword", () => {
  beforeEach(() => {
    hashedInputs.length = 0
  })

  it("hashes the NFC form", async () => {
    const stored = await LocalAuth.hashPassword(DECOMPOSED)
    expect(stored.passwordHash.startsWith("$argon2id$")).toBe(true)
    expect(hashedInputs).toEqual([DECOMPOSED.normalize("NFC")])
  })

  it("hashes a full-width password as typed, because NFC leaves it unchanged", async () => {
    await LocalAuth.hashPassword(FULL_WIDTH)
    expect(hashedInputs).toEqual([FULL_WIDTH])
  })
})

describe("LocalAuth.matchPassword verify-call invariance", () => {
  beforeEach(() => {
    verifiedInputs.length = 0
  })

  async function counts(cases: readonly (readonly [LocalAuthStored, string])[]): Promise<number[]> {
    const result: number[] = []
    for (const [stored, input] of cases) {
      verifiedInputs.length = 0
      await LocalAuth.matchPassword(stored, input)
      result.push(verifiedInputs.length)
    }
    return result
  }

  it("runs exactly one verify whatever the input, the row or the result", async () => {
    const nfc = await LocalAuth.hashPassword(COMPOSED)
    for (const input of [COMPOSED, FULL_WIDTH, DECOMPOSED, LIGATURE]) {
      expect(
        await counts([
          [nfc, input],
          [nfc, `${input}x`],
          [null, input],
        ]),
      ).toEqual([1, 1, 1])
    }
  })
})

describe("LocalAuth.matchPassword equivalence under NFC", () => {
  it("matches composed and decomposed forms of the same password", async () => {
    const stored = await LocalAuth.hashPassword(COMPOSED)
    expect(await LocalAuth.matchPassword(stored, DECOMPOSED)).toBe(true)
    expect(await LocalAuth.matchPassword(stored, COMPOSED)).toBe(true)
  })

  it("treats full-width and ligature forms as different passwords", async () => {
    expect(await LocalAuth.matchPassword(await LocalAuth.hashPassword(PLAIN), FULL_WIDTH)).toBe(false)
    expect(await LocalAuth.matchPassword(await LocalAuth.hashPassword(FULL_WIDTH), PLAIN)).toBe(false)
    expect(await LocalAuth.matchPassword(await LocalAuth.hashPassword("five-violet-kettle-47"), LIGATURE)).toBe(false)
    expect(await LocalAuth.matchPassword(await LocalAuth.hashPassword(LIGATURE), LIGATURE)).toBe(true)
  })

  it("refuses a wrong password", async () => {
    const stored = await LocalAuth.hashPassword(COMPOSED)
    expect(await LocalAuth.matchPassword(stored, "wrong-violet-kettle-47")).toBe(false)
  })

  it("never matches without a stored password, even with the decoy password", async () => {
    expect(await LocalAuth.matchPassword(null, "constant-time-decoy-password-value")).toBe(false)
  })

  it("never accepts the raw form of a non-NFC password", async () => {
    const rawHash = { passwordHash: await realHash(DECOMPOSED) }
    expect(await LocalAuth.matchPassword(rawHash, DECOMPOSED)).toBe(false)
  })

  it("never throws on a malformed stored hash", async () => {
    expect(await LocalAuth.matchPassword({ passwordHash: "not-a-real-hash" }, COMPOSED)).toBe(false)
  })
})

describe("LocalAuth unassigned code points", () => {
  const UNASSIGNED = String.fromCodePoint(0x0378)

  it("refuses an unassigned code point when a password is set", async () => {
    expect(await LocalAuth.passwordPolicyError(`violet-kettle-47${UNASSIGNED}`)).toMatch(/not assigned/i)
  })
})

const DECOMPOSED_PASSPHRASE = "violet kettle e\u0301te harbour 47"

describe("LocalAuth.passwordPolicyError with the optional HIBP lookup", () => {
  const PASSPHRASE = "violet kettle harbour 47"
  const suffix = createHash("sha1").update(PASSPHRASE, "utf8").digest("hex").toUpperCase().slice(5)
  const previous = process.env.PASSWORD_BREACH_LOOKUP

  afterEach(() => {
    if (previous === undefined) delete process.env.PASSWORD_BREACH_LOOKUP
    else process.env.PASSWORD_BREACH_LOOKUP = previous
  })

  it("refuses a password HIBP reports as breached when the lookup is on", async () => {
    process.env.PASSWORD_BREACH_LOOKUP = "hibp"
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => new Response(`${suffix}:12`))
    try {
      expect(await LocalAuth.passwordPolicyError(PASSPHRASE)).toMatch(/compromised/i)
      expect(fetchSpy).toHaveBeenCalledTimes(1)
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it("sends the NFC form, the form it stores and screens, to HIBP", async () => {
    process.env.PASSWORD_BREACH_LOOKUP = "hibp"
    const nfcPrefix = createHash("sha1")
      .update(DECOMPOSED_PASSPHRASE.normalize("NFC"), "utf8")
      .digest("hex")
      .toUpperCase()
      .slice(0, 5)
    const rawPrefix = createHash("sha1").update(DECOMPOSED_PASSPHRASE, "utf8").digest("hex").toUpperCase().slice(0, 5)
    expect(nfcPrefix).not.toBe(rawPrefix)
    const urls: string[] = []
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async (input: string | URL | Request) => {
      urls.push(String(input instanceof Request ? input.url : input))
      return new Response("")
    })
    try {
      await LocalAuth.passwordPolicyError(DECOMPOSED_PASSPHRASE)
      expect(urls).toHaveLength(1)
      expect(urls[0]).toContain(nfcPrefix)
      expect(urls[0]).not.toContain(rawPrefix)
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it("accepts the password when HIBP is unreachable", async () => {
    process.env.PASSWORD_BREACH_LOOKUP = "hibp"
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => {
      throw new TypeError("fetch failed")
    })
    try {
      expect(await LocalAuth.passwordPolicyError(PASSPHRASE)).toBeNull()
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it("does not call HIBP for a password the offline policy already refuses", async () => {
    process.env.PASSWORD_BREACH_LOOKUP = "hibp"
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => new Response(`${suffix}:12`))
    try {
      expect(await LocalAuth.passwordPolicyError("short")).toMatch(/at least 12/i)
      expect(await LocalAuth.passwordPolicyError("password1234")).toMatch(/too common/i)
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it("never calls out when the lookup is off", async () => {
    delete process.env.PASSWORD_BREACH_LOOKUP
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(async () => new Response(`${suffix}:12`))
    try {
      expect(await LocalAuth.passwordPolicyError(PASSPHRASE)).toBeNull()
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      fetchSpy.mockRestore()
    }
  })
})
