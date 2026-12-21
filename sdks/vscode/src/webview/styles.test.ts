import { describe, expect, it } from "bun:test"
import { join } from "node:path"

const STYLES = join(import.meta.dir, "styles")
const entry = await Bun.file(join(import.meta.dir, "styles.css")).text()
const sheetNames = [...entry.matchAll(/@import "\.\/styles\/([a-z-]+\.css)";/g)].map((match) => match[1] ?? "")
const sheets = await Promise.all(
  sheetNames.map(async (name) => ({ name, css: await Bun.file(join(STYLES, name)).text() })),
)
const motion = sheets.find(({ name }) => name === "motion.css")?.css ?? ""
const surface = sheets.find(({ name }) => name === "surface.css")?.css ?? ""

function block(css: string, opener: string): string {
  const start = css.indexOf(opener)
  if (start < 0) return ""
  let depth = 0
  for (let index = css.indexOf("{", start); index < css.length; index += 1) {
    if (css.charAt(index) === "{") depth += 1
    if (css.charAt(index) === "}") depth -= 1
    if (depth === 0) return css.slice(start, index + 1)
  }
  return ""
}

describe("chat view styles", () => {
  it("bundle every stylesheet in the styles folder", () => {
    expect(sheetNames).toContain("motion.css")
    expect(sheetNames.at(-1)).toBe("motion.css")
    expect(sheetNames.length).toBeGreaterThan(10)
  })

  it("colour everything from theme tokens, never a raw colour", () => {
    for (const { name, css } of sheets) {
      expect({ name, raw: css.match(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/gi) }).toEqual({ name, raw: null })
    }
  })

  it("press buttons and chips in to 0.97 over the 160ms ease-out", () => {
    expect(surface).toContain("--eg-press: 160ms;")
    expect(surface).toContain("--eg-ease-out: cubic-bezier(0.22, 1, 0.36, 1);")
    const press = block(motion, ":is(\n    .eg-btn,")
    for (const control of [".eg-btn", ".eg-icon-btn", ".eg-send", ".eg-attach", ".eg-select", ".eg-toast-close"]) {
      expect(press).toContain(control)
    }
    expect(press).toContain("scale: 0.97;")
  })

  it("open disclosures and the background list with a short drop-in", () => {
    expect(motion).toContain("@keyframes eg-drop-in")
    expect(motion).toMatch(/\[open\] > :not\(summary\),\n\.eg-bg-list \{[^}]*eg-drop-in 0\.18s/)
  })

  it("turns every animation, transition and press off for reduced motion", () => {
    const reduced = block(motion, "@media (prefers-reduced-motion: reduce)")
    expect(reduced).toContain("animation-duration: 0.01ms !important;")
    expect(reduced).toContain("animation-iteration-count: 1 !important;")
    expect(reduced).toContain("transition-duration: 0.01ms !important;")
    expect(reduced).toMatch(/:active:not\(:disabled\) \{\s*scale: none;/)
    for (const { name, css } of sheets) {
      if (name === "motion.css") continue
      expect({ name, media: css.includes("prefers-reduced-motion") }).toEqual({ name, media: false })
    }
  })

  it("draws the light trace from the trace token, without glow in high contrast", () => {
    expect(surface).toMatch(/:root\[data-palette="contrast"\] \{\s*--eg-trace-glow: none;/)
    const traced = sheets.filter(({ css }) => css.includes("background: var(--eg-trace);"))
    expect(traced.map(({ name }) => name).sort()).toEqual(["harness.css", "session-work.css", "tools.css"])
  })

  it("keeps notices softly tinted with normal-colour text", () => {
    const notices = sheets.find(({ name }) => name === "notices.css")?.css ?? ""
    for (const surfaceClass of [".eg-callout {", ".eg-toast {"]) {
      const rule = block(notices, surfaceClass)
      expect(rule).toMatch(/color: var\(--(foreground|popover-foreground)\);/)
      expect(rule).not.toMatch(/background: var\(--(destructive|warning|info|success)\);/)
    }
  })

  it("swaps to the navy-bar mark on light grounds so the bars stay visible", () => {
    expect(surface).toMatch(/:root:not\(\.dark\) :is\(\.eg-brand-logo, \.eg-agent-logo, \.eg-start-logo\) \{\s*content: url\("\.\.\/\.\.\/\.\.\/images\/logo-mark-eg-on-light\.svg"\);/)
  })
})

describe("chat view brand marks", () => {
  const images = join(import.meta.dir, "..", "..", "images")
  const branding = join(import.meta.dir, "..", "..", "..", "..", "packages", "admin-console", "branding")

  const bytes = (folder: string, name: string) => Bun.file(join(folder, name)).bytes()

  it("are byte copies of the brand masters", async () => {
    expect(await bytes(images, "logo-mark-eg.svg")).toEqual(await bytes(branding, "logo-mark-eg.svg"))
    expect(await bytes(images, "logo-mark-eg-on-light.svg")).toEqual(await bytes(branding, "logo-dark.svg"))
  })
})
