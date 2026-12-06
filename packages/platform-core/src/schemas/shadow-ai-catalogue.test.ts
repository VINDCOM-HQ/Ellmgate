import { describe, expect, it } from "bun:test"
import { ShadowAiCatalogue } from "./shadow-ai-catalogue"

const app = {
  id: "app.openai.chatgpt",
  name: "ChatGPT",
  vendor: "OpenAI",
  source: "installed_app",
  match: { windowsDisplayNames: ["ChatGPT"], macBundleIds: ["com.openai.chat"] },
  provenance: [{ field: "macBundleIds", url: "https://formulae.brew.sh/api/cask/chatgpt.json", checked: "2026-11-28" }],
}

const server = {
  id: "server.ollama.api",
  name: "Ollama API",
  vendor: "Ollama",
  source: "local_model_server",
  match: {
    ports: [11434],
    probePath: "/api/version",
    versionKey: "version",
    modelsPath: "/api/tags",
    modelsFormat: "ollamaTags",
  },
}

const store = {
  id: "model.ollama.models",
  name: "Ollama models",
  vendor: "Ollama",
  source: "model_file",
  match: {
    stores: [{ os: ["windows", "macos", "linux"], base: "home", path: [".ollama", "models"], layout: "ollama" }],
  },
}

const catalogue = { schemaVersion: 1, catalogueVersion: "2026.11.1", entries: [app, server, store] }

describe("ShadowAiCatalogue", () => {
  it("accepts a catalogue of typed signatures", () => {
    expect(ShadowAiCatalogue.Catalogue.safeParse(catalogue).success).toBe(true)
  })

  it("refuses an id whose prefix does not name the source", () => {
    const wrong = { ...app, id: "cli.openai.chatgpt" }
    expect(ShadowAiCatalogue.Catalogue.safeParse({ ...catalogue, entries: [wrong] }).success).toBe(false)
  })

  it("refuses duplicate ids", () => {
    expect(ShadowAiCatalogue.Catalogue.safeParse({ ...catalogue, entries: [app, app] }).success).toBe(false)
  })

  it("refuses a signature with nothing to match", () => {
    expect(ShadowAiCatalogue.Entry.safeParse({ ...app, match: {} }).success).toBe(false)
  })

  it("refuses unknown keys, so a pushed catalogue cannot add behaviour", () => {
    expect(ShadowAiCatalogue.Entry.safeParse({ ...app, match: { ...app.match, script: "rm" } }).success).toBe(false)
    expect(ShadowAiCatalogue.Entry.safeParse({ ...app, run: true }).success).toBe(false)
  })

  it("probes only unprivileged ports and plain paths", () => {
    expect(ShadowAiCatalogue.Entry.safeParse({ ...server, match: { ...server.match, ports: [80] } }).success).toBe(
      false,
    )
    expect(
      ShadowAiCatalogue.Entry.safeParse({ ...server, match: { ...server.match, probePath: "http://evil/" } }).success,
    ).toBe(false)
  })

  it("refuses a store path that climbs out of its base folder", () => {
    const climbing = { ...store, match: { stores: [{ ...store.match.stores[0], path: ["..", "other"] }] } }
    expect(ShadowAiCatalogue.Entry.safeParse(climbing).success).toBe(false)
    const separated = { ...store, match: { stores: [{ ...store.match.stores[0], path: ["a/b"] }] } }
    expect(ShadowAiCatalogue.Entry.safeParse(separated).success).toBe(false)
  })

  it("needs a recorded source for every store or bundle identifier", () => {
    expect(ShadowAiCatalogue.Entry.safeParse({ ...app, provenance: [] }).success).toBe(false)
    const browser = {
      id: "browser.a.b",
      name: "A",
      vendor: "V",
      source: "browser_extension",
      match: { chromiumIds: ["a".repeat(32)] },
    }
    expect(ShadowAiCatalogue.Entry.safeParse(browser).success).toBe(false)
    const sourced = {
      ...browser,
      provenance: [{ field: "chromiumIds", url: "https://chromewebstore.google.com/detail/x", checked: "2026-11-28" }],
    }
    expect(ShadowAiCatalogue.Entry.safeParse(sourced).success).toBe(true)
  })

  it("refuses provenance for a field the entry does not match on", () => {
    const extra = { field: "linuxDesktopIds", url: "https://flathub.org/apps/x", checked: "2026-11-28" }
    expect(ShadowAiCatalogue.Entry.safeParse({ ...app, provenance: [...app.provenance, extra] }).success).toBe(false)
  })

  it("accepts only https provenance URLs and ISO dates", () => {
    const withSource = (url: string, checked: string) => ({
      ...app,
      provenance: [{ field: "macBundleIds", url, checked }],
    })
    expect(ShadowAiCatalogue.Entry.safeParse(withSource("https://a.example/x?y=1", "2026-11-28")).success).toBe(true)
    expect(ShadowAiCatalogue.Entry.safeParse(withSource("http://a.example/x", "2026-11-28")).success).toBe(false)
    expect(ShadowAiCatalogue.Entry.safeParse(withSource("https://A.example/x", "2026-11-28")).success).toBe(false)
    expect(ShadowAiCatalogue.Entry.safeParse(withSource("https://a.example/x y", "2026-11-28")).success).toBe(false)
    expect(ShadowAiCatalogue.Entry.safeParse(withSource("https://a.example/x", "28 November")).success).toBe(false)
  })

  it("accepts only calendar catalogue versions", () => {
    expect(ShadowAiCatalogue.Catalogue.safeParse({ ...catalogue, catalogueVersion: "latest" }).success).toBe(false)
  })
})
