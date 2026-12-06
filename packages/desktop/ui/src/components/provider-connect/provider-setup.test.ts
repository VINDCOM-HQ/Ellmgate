import { describe, expect, test } from "bun:test"

const source = await Bun.file(new URL("./provider-setup.tsx", import.meta.url)).text()

async function localeTexts(): Promise<string[]> {
  const localeDir = new URL("../../i18n/", import.meta.url)
  const glob = new Bun.Glob("*.ts")
  const files = await Array.fromAsync(glob.scan({ cwd: Bun.fileURLToPath(localeDir) }))
  return Promise.all(
    files.filter((file) => !file.endsWith(".test.ts")).map((file) => Bun.file(new URL(file, localeDir)).text()),
  )
}

describe("the provider dialog offers no per-user provider sign-in", () => {
  test("it starts and completes no provider authorization", () => {
    expect(source).not.toContain("startProviderAuthorization")
    expect(source).not.toContain("completeProviderAuthorization")
    expect(source).not.toContain("openLink")
  })

  test("it points the user to their administrator", () => {
    expect(source).toContain("connect.state.adminOnly")
  })

  test("no locale keeps the device-code sign-in strings", async () => {
    for (const text of await localeTexts()) {
      expect(text).not.toContain("connect.device.")
      expect(text).not.toContain("connect.pickMethod")
      expect(text).not.toContain("connect.done.")
    }
  })
})

describe("the dialog introduces no colour of its own", () => {
  test("no raw hex, rgb or hsl literal", () => {
    expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(source).not.toMatch(/\brgba?\s*\(/)
    expect(source).not.toMatch(/\bhsla?\s*\(/)
  })
})

describe("the dialog offers no consumer-subscription sign-in", () => {
  test("no Claude Pro/Max or Anthropic-specific sign-in branch", () => {
    expect(source).not.toContain("anthropicProMax")
    expect(source).not.toMatch(/props\.provider === "anthropic"/)
  })

  test("no locale advertises Claude Pro/Max sign-in", async () => {
    for (const text of await localeTexts()) {
      expect(text).not.toContain("Pro/Max")
      expect(text).not.toContain("anthropicProMax")
      expect(text).not.toContain("dialog.provider.anthropic.note")
      expect(text).not.toContain("modal.provider.anthropic.note")
    }
  })
})

describe("the dialog has no pasted authorization-code sign-in", () => {
  test("the dialog never submits a pasted code to the callback", () => {
    expect(source).not.toContain("provider.connect.oauth.code")
    expect(source).not.toContain("vendor.connect.oauth.code")
    expect(source).not.toContain('formData.get("code")')
  })

  test("no locale keeps the authorization-code strings", async () => {
    for (const text of await localeTexts()) {
      expect(text).not.toContain("vendor.connect.oauth.code.")
    }
  })
})
