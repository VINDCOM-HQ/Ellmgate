import { describe, expect, it } from "bun:test"
import { Marked } from "marked"
import { RemoteImage, type ImageAttributeTarget } from "./remote-image"

const modelMarkdown = new Marked({
  renderer: {
    image({ href, title, text }) {
      return RemoteImage.imageHtml(href, text, title)
    },
  },
})

async function render(markdown: string): Promise<string> {
  return RemoteImage.neutraliseHtml(await modelMarkdown.parse(markdown))
}

const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

function fakeElement(
  tagName: string,
  attributes: Record<string, string>,
): ImageAttributeTarget & {
  readonly attributes: Record<string, string>
} {
  const state: Record<string, string> = { ...attributes }
  return {
    tagName,
    attributes: state,
    getAttribute: (name) => state[name] ?? null,
    removeAttribute: (name) => {
      delete state[name]
    },
    setAttribute: (name, value) => {
      state[name] = value
    },
  }
}

describe("model output images", () => {
  it("turns a remote markdown image into a placeholder that names the host and loads nothing", async () => {
    const html = await render("![x](https://evil.example/a.png?d=s)")
    expect(html).not.toContain("<img")
    expect(html).toContain("[image: evil.example]")
    expect(html).toContain('data-remote-image="evil.example"')
  })

  it("treats a protocol-relative image as remote", async () => {
    const html = await render("![x](//evil.example/b.png)")
    expect(html).not.toContain("<img")
    expect(html).toContain("[image: evil.example]")
  })

  it("still renders a data:image as an <img>", async () => {
    const html = await render(`![dot](${PNG})`)
    expect(html).toContain("<img")
    expect(html).toContain("data:image/png")
  })

  it("still renders a blob: image", () => {
    expect(RemoteImage.imageHtml("blob:https://console.example/1234", "chart", null)).toContain("<img")
  })

  it("neutralises raw HTML <img src=https://...> in model output", async () => {
    for (const raw of [
      '<img src="https://evil.example/c.png?d=1">',
      "<img src=https://evil.example/c.png>",
      "<IMG SRC='https://evil.example/c.png'>",
      "<img/src=https://evil.example/c.png>",
      '<img src="data:image/png;base64,AA" srcset="https://evil.example/c.png 2x">',
    ]) {
      const html = await render(`text ${raw} more`)
      expect(`${raw} -> ${/<img/i.test(html)}`).toBe(`${raw} -> false`)
    }
  })

  it("strips remote URLs from <source> and <video poster>", async () => {
    const html = await render(
      '<picture><source srcset="https://evil.example/d.webp"></picture><video poster="https://evil.example/p.png"></video>',
    )
    expect(html).not.toContain("evil.example")
  })

  it("keeps escaped image markup inside code blocks as text", async () => {
    const html = await render("```html\n<img src=https://evil.example/e.png>\n```")
    expect(html).not.toMatch(/<img/i)
  })
})

describe("RemoteImage.enforceOnElement (sanitiser hook)", () => {
  it("removes remote src and srcset from an image and records the host", () => {
    const element = fakeElement("IMG", { src: "https://evil.example/a.png", srcset: "https://evil.example/a2.png 2x" })
    RemoteImage.enforceOnElement(element)
    expect(element.attributes).toEqual({ "data-remote-image": "evil.example" })
  })

  it("keeps a data: image source", () => {
    const element = fakeElement("img", { src: PNG })
    RemoteImage.enforceOnElement(element)
    expect(element.attributes.src).toBe(PNG)
  })

  it("removes remote SVG image references", () => {
    const element = fakeElement("image", { href: "https://evil.example/s.png", "xlink:href": "//evil.example/t.png" })
    RemoteImage.enforceOnElement(element)
    expect(element.attributes.href).toBeUndefined()
    expect(element.attributes["xlink:href"]).toBeUndefined()
  })

  it("drops a style attribute that loads a remote background", () => {
    const element = fakeElement("div", { style: "background:url('https://evil.example/bg.png')" })
    RemoteImage.enforceOnElement(element)
    expect(element.attributes.style).toBeUndefined()
  })

  it("leaves ordinary links alone", () => {
    const element = fakeElement("a", { href: "https://docs.example/page" })
    RemoteImage.enforceOnElement(element)
    expect(element.attributes.href).toBe("https://docs.example/page")
  })
})
