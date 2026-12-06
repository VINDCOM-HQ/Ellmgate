import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { imageFallback, type FallbackImage } from "./image-fallback"

const SRC = fileURLToPath(new URL("..", import.meta.url))

class FakeImage extends EventTarget implements FallbackImage {
  constructor(
    public complete: boolean,
    private readonly decodeResult: "ok" | "broken" | "pending",
  ) {
    super()
  }

  decode(): Promise<void> {
    if (this.decodeResult === "ok") return Promise.resolve()
    if (this.decodeResult === "broken") return Promise.reject(new Error("EncodingError"))
    return new Promise<void>(() => undefined)
  }
}

async function settle(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
}

function svelteFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return svelteFiles(path)
    return path.endsWith(".svelte") ? [path] : []
  })
}

describe("imageFallback", () => {
  it("reports a load error that happens after the image is attached", async () => {
    const failures: string[] = []
    const image = new FakeImage(false, "pending")
    imageFallback(() => failures.push("failed"))(image)
    image.dispatchEvent(new Event("error"))
    await settle()
    expect(failures).toEqual(["failed"])
  })

  it("reports an image that had already failed before hydration attached the listener", async () => {
    const failures: string[] = []
    imageFallback(() => failures.push("failed"))(new FakeImage(true, "broken"))
    await settle()
    expect(failures).toEqual(["failed"])
  })

  it("stays quiet for an image that loaded before hydration", async () => {
    const failures: string[] = []
    imageFallback(() => failures.push("failed"))(new FakeImage(true, "ok"))
    await settle()
    expect(failures).toEqual([])
  })

  it("stops listening once the element is torn down", async () => {
    const failures: string[] = []
    const image = new FakeImage(false, "pending")
    const cleanup = imageFallback(() => failures.push("failed"))(image)
    if (typeof cleanup === "function") cleanup()
    image.dispatchEvent(new Event("error"))
    await settle()
    expect(failures).toEqual([])
  })

  it("ignores a late decode rejection after teardown", async () => {
    const failures: string[] = []
    let reject: (error: Error) => void = () => undefined
    const image = new FakeImage(true, "pending")
    image.decode = () =>
      new Promise<void>((_resolve, rejectDecode) => {
        reject = rejectDecode
      })
    const cleanup = imageFallback(() => failures.push("failed"))(image)
    if (typeof cleanup === "function") cleanup()
    reject(new Error("EncodingError"))
    await settle()
    expect(failures).toEqual([])
  })
})

describe("inline event handlers under the console CSP", () => {
  it("no component uses onerror or onload attributes, which Svelte SSR renders as inline handlers", () => {
    const offenders = svelteFiles(SRC).filter((file) =>
      /<img\b[^>]*\son(?:error|load)=/s.test(readFileSync(file, "utf8")),
    )
    expect(offenders).toEqual([])
  })
})
