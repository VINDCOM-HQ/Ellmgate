import { describe, expect, it } from "bun:test"
import { PasswordScreen } from "#lib/server/password-screen.ts"
import { CompromisedPasswordList, type CompromisedPasswordLookup } from "#lib/server/compromised-password-list.ts"

const EMAIL = "jordan.member@corp.example"

describe("PasswordScreen.rejectionReason", () => {
  it("accepts a long, unrelated passphrase", async () => {
    expect(await PasswordScreen.rejectionReason("Tr0ub4dor&3-new-password", { email: EMAIL })).toBeNull()
    expect(await PasswordScreen.rejectionReason("violet kettle harbour 47", { email: EMAIL })).toBeNull()
  })

  it.each(["password1234", "Password1234!", "123456789012", "qwertyuiop123", "P@ssw0rd1234", "iloveyou1234"])(
    "rejects the known-compromised password %p",
    async (password) => {
      expect(await PasswordScreen.rejectionReason(password, { email: EMAIL })).toBe(PasswordScreen.COMPROMISED_MESSAGE)
    },
  )

  it("matches the compromised list case- and punctuation-insensitively", async () => {
    expect(await PasswordScreen.rejectionReason("PASSWORD-1234", { email: EMAIL })).toBe(
      PasswordScreen.COMPROMISED_MESSAGE,
    )
    expect(await PasswordScreen.rejectionReason("Qwerty_Uiop_123", { email: EMAIL })).toBe(
      PasswordScreen.COMPROMISED_MESSAGE,
    )
  })

  it.each(["aaaaaaaaaaaa", "abcabcabcabc", "121212121212", "zzzzzzzzzzzzzzzz"])(
    "rejects the repetitive password %p",
    async (password) => {
      expect(await PasswordScreen.rejectionReason(password, { email: EMAIL })).toBe(PasswordScreen.COMPROMISED_MESSAGE)
    },
  )

  it.each(["abcdefghijklmn", "0123456789012", "9876543210987", "zyxwvutsrqpon"])(
    "rejects the sequential password %p",
    async (password) => {
      expect(await PasswordScreen.rejectionReason(password, { email: EMAIL })).toBe(PasswordScreen.COMPROMISED_MESSAGE)
    },
  )

  it("rejects a password built from the account email", async () => {
    expect(await PasswordScreen.rejectionReason("jordan.member-2026", { email: EMAIL })).toBe(
      PasswordScreen.CONTEXT_MESSAGE,
    )
    expect(await PasswordScreen.rejectionReason("xx-JORDAN.MEMBER@corp.example", { email: EMAIL })).toBe(
      PasswordScreen.CONTEXT_MESSAGE,
    )
  })

  it("does not reject on a very short email local part", async () => {
    expect(await PasswordScreen.rejectionReason("violet kettle harbour 47", { email: "vi@corp.example" })).toBeNull()
  })

  it("handles an empty or unusual email without throwing", async () => {
    expect(await PasswordScreen.rejectionReason("violet kettle harbour 47", { email: "" })).toBeNull()
    expect(await PasswordScreen.rejectionReason("violet kettle harbour 47", { email: "no-at-sign" })).toBeNull()
  })

  it("accepts unicode passphrases that are not repetitive", async () => {
    expect(await PasswordScreen.rejectionReason("kängurú-wombat-🦘-glider", { email: EMAIL })).toBeNull()
  })
})

describe("PasswordScreen.create with the offline list", () => {
  const listed = CompromisedPasswordList.fromBytes(CompromisedPasswordList.encode(["outback-sunrise-77"]))

  it("refuses a password the offline list holds and the built-in list does not", async () => {
    const screen = PasswordScreen.create(async () => listed)
    expect(await screen.rejectionReason("Outback Sunrise 77", { email: EMAIL })).toBe(
      PasswordScreen.COMPROMISED_MESSAGE,
    )
    expect(await screen.rejectionReason("violet kettle harbour 47", { email: EMAIL })).toBeNull()
  })

  it("waits for a list that is still loading instead of answering from the built-in list", async () => {
    let finishLoading: (list: CompromisedPasswordLookup | null) => void = () => {}
    const loading = new Promise<CompromisedPasswordLookup | null>((resolve) => {
      finishLoading = resolve
    })
    const screen = PasswordScreen.create(() => loading)
    const answers: (string | null)[] = []
    const pending = screen.rejectionReason("outback-sunrise-77", { email: EMAIL }).then((answer) => {
      answers.push(answer)
      return answer
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(answers).toEqual([])
    finishLoading(listed)
    expect(await pending).toBe(PasswordScreen.COMPROMISED_MESSAGE)
  })

  it("keeps the built-in screen in force when no offline list is available", async () => {
    const screen = PasswordScreen.create(async () => null)
    expect(await screen.rejectionReason("password1234", { email: EMAIL })).toBe(PasswordScreen.COMPROMISED_MESSAGE)
    expect(await screen.rejectionReason("outback-sunrise-77", { email: EMAIL })).toBeNull()
  })

  it("REGRESSION: the bundled list does not refuse emoji-only passphrases", async () => {
    expect(await PasswordScreen.rejectionReason("🦘🐨🦉🐍🦈🐊🌏🔥⛵🎯🧭🪃", { email: EMAIL })).toBeNull()
  })
})
