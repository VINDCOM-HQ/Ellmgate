import { describe, expect, test } from "bun:test"
import { fileURLToPath } from "node:url"
import { dict as en } from "@/i18n/en"
import {
  LINK_OPEN_BLOCKED_REASONS,
  linkBlockedMessageKey,
  openLinkWithShellOpener,
  openLinkWithWindowOpener,
} from "./open-link"

const TARGET = "https://provider.example.com/consent?state=abc"

const APP_SRC = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\\/]$/, "")

const DESKTOP_SRC = fileURLToPath(new URL("../../../src", import.meta.url)).replace(/[\\\/]$/, "")

describe("a browser that refuses a popup is reported, not counted as opened", () => {
  test("a returned window means the link opened", async () => {
    const outcome = await openLinkWithWindowOpener(() => ({ closed: false }), TARGET)
    expect(outcome).toEqual({ kind: "opened" })
  })

  test("the url and a new-tab target are what the browser is asked for", async () => {
    const seen: Array<{ url: string; target: string }> = []
    await openLinkWithWindowOpener((url, target) => {
      seen.push({ url, target })
      return { closed: false }
    }, TARGET)
    expect(seen).toEqual([{ url: TARGET, target: "_blank" }])
  })

  test("a null return is a blocked popup rather than a success", async () => {
    const outcome = await openLinkWithWindowOpener(() => null, TARGET)
    expect(outcome).toEqual({ kind: "blocked", reason: "popup_blocked" })
  })

  test("an undefined return is a blocked popup rather than a success", async () => {
    const outcome = await openLinkWithWindowOpener(() => undefined, TARGET)
    expect(outcome).toEqual({ kind: "blocked", reason: "popup_blocked" })
  })

  test("a window handed back already closed is a blocked popup", async () => {
    const outcome = await openLinkWithWindowOpener(() => ({ closed: true }), TARGET)
    expect(outcome).toEqual({ kind: "blocked", reason: "popup_blocked" })
  })

  test("a throwing window opener is reported as a failed open", async () => {
    const outcome = await openLinkWithWindowOpener(() => {
      throw new Error("denied by the embedder")
    }, TARGET)
    expect(outcome).toEqual({ kind: "blocked", reason: "open_failed" })
  })
})

describe("a shell open that rejects is reported, not swallowed", () => {
  test("a resolved open means the link opened", async () => {
    const seen: string[] = []
    const outcome = await openLinkWithShellOpener(async (url) => void seen.push(url), TARGET)
    expect(seen).toEqual([TARGET])
    expect(outcome).toEqual({ kind: "opened" })
  })

  test("a rejected open is reported as a failed open", async () => {
    const outcome = await openLinkWithShellOpener(() => Promise.reject(new Error("no handler for scheme")), TARGET)
    expect(outcome).toEqual({ kind: "blocked", reason: "open_failed" })
  })

  test("a synchronous throw is reported as a failed open", async () => {
    const outcome = await openLinkWithShellOpener(() => {
      throw new Error("plugin missing")
    }, TARGET)
    expect(outcome).toEqual({ kind: "blocked", reason: "open_failed" })
  })

  test("the failure never reaches the caller as a rejection", async () => {
    const pending = openLinkWithShellOpener(() => Promise.reject(new Error("no handler for scheme")), TARGET)
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(await pending).toEqual({ kind: "blocked", reason: "open_failed" })
  })
})

describe("a caller that ignores the outcome cannot strand a rejection", () => {
  async function exitCodeOf(body: string): Promise<number> {
    const child = Bun.spawn(["bun", "-e", body], { stdout: "pipe", stderr: "pipe" })
    return await child.exited
  }

  const guard = `process.on("unhandledRejection", () => process.exit(7))`
  const settle = `await new Promise((resolve) => setTimeout(resolve, 50)); process.exit(0)`

  test("the guard used by this test really does catch a stranded rejection", async () => {
    expect(await exitCodeOf(`${guard}; Promise.reject(new Error("control")); ${settle}`)).toBe(7)
  })

  test("neither seam builder strands a rejection when its result is dropped", async () => {
    const modulePath = JSON.stringify(fileURLToPath(new URL("./open-link.ts", import.meta.url)))
    const body = [
      `const seam = await import(${modulePath})`,
      guard,
      `seam.openLinkWithShellOpener(() => Promise.reject(new Error("no handler")), ${JSON.stringify(TARGET)})`,
      `seam.openLinkWithWindowOpener(() => null, ${JSON.stringify(TARGET)})`,
      `seam.openLinkWithWindowOpener(() => { throw new Error("denied") }, ${JSON.stringify(TARGET)})`,
      settle,
    ].join("\n")
    expect(await exitCodeOf(body)).toBe(0)
  })
})

describe("every blocked shape says something the reader can act on", () => {
  test("each reason carries its own key and its own English sentence", () => {
    const keys = LINK_OPEN_BLOCKED_REASONS.map((reason) => linkBlockedMessageKey(reason))
    expect(new Set(keys).size).toBe(LINK_OPEN_BLOCKED_REASONS.length)

    const messages = keys.map((key) => en[key])
    for (const message of messages) {
      expect(typeof message).toBe("string")
      expect(message.length).toBeGreaterThan(0)
    }
    expect(new Set(messages).size).toBe(LINK_OPEN_BLOCKED_REASONS.length)
  })

  test("a blocked popup names the setting the reader has to change", () => {
    expect(en[linkBlockedMessageKey("popup_blocked")].toLowerCase()).toContain("pop-up")
  })

  test("the taxonomy is exactly the two shapes the two builds can produce", () => {
    expect([...LINK_OPEN_BLOCKED_REASONS]).toEqual(["popup_blocked", "open_failed"])
  })
})

describe("no call site of the seam can leave a promise floating", () => {
  async function sources(root: string, label: string): Promise<ReadonlyArray<{ file: string; text: string }>> {
    const glob = new Bun.Glob("**/*.{ts,tsx}")
    const files: Array<{ file: string; text: string }> = []
    for await (const relative of glob.scan({ cwd: root })) {
      if (relative.endsWith(".test.ts") || relative.endsWith(".test.tsx")) continue
      files.push({
        file: `${label}/${relative.replaceAll("\\", "/")}`,
        text: await Bun.file(`${root}/${relative}`).text(),
      })
    }
    return files
  }

  async function everySource(): Promise<ReadonlyArray<{ file: string; text: string }>> {
    return [...(await sources(APP_SRC, "app")), ...(await sources(DESKTOP_SRC, "desktop"))]
  }

  test("every host openLink call is either awaited or explicitly discarded", async () => {
    const unguarded: string[] = []
    let calls = 0

    for (const { file, text } of await everySource()) {
      for (const line of text.split("\n")) {
        for (const match of line.matchAll(/(?:platform|host|hostBridge)\.openLink\(/g)) {
          calls += 1
          if (/(?:void|await)\s+$/.test(line.slice(0, match.index))) continue
          unguarded.push(`${file}: ${line.trim()}`)
        }
      }
    }

    expect(calls).toBeGreaterThan(0)
    expect(unguarded).toEqual([])
  })

  test("the surfaces that reach the seam are the ones this change audited", async () => {
    const reaching = (await everySource())
      .filter(({ text }) => /(?:platform|host|hostBridge)\.openLink\(|useLinkOpener\(\)/.test(text))
      .map(({ file }) => file)

    expect(reaching.sort()).toEqual([
      "app/components/settings/servers-tab.tsx",
      "app/hooks/use-link-opener.ts",
      "app/pages/crash-screen.tsx",
      "app/pages/shell.tsx",
      "desktop/shell/desktop-root.tsx",
    ])
  })

  test("no surface reaches past the seam for a browser of its own", async () => {
    const offenders = (await sources(APP_SRC, "app"))
      .filter(({ text }) => /window\.open\(|@tauri-apps\/plugin-shell/.test(text))
      .map(({ file }) => file)
    expect(offenders).toEqual([])
  })
})
