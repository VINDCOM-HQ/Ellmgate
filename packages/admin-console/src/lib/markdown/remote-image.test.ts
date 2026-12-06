import { describe, expect, it } from "bun:test"
import { Marked } from "marked"
import { RemoteImage } from "./remote-image"
import { modelImageRenderer } from "./model-output-sanitizer"

const markdown = new Marked({ async: false, renderer: { image: modelImageRenderer } })

function render(text: string): string {
  const parsed = markdown.parse(text)
  return RemoteImage.neutraliseHtml(typeof parsed === "string" ? parsed : "")
}

describe("console model output images", () => {
  it("renders a remote markdown image as a placeholder link naming the host", () => {
    const html = render("![x](https://evil.example/a.png?d=s)")
    expect(html).not.toContain("<img")
    expect(html).toContain("[image: evil.example]")
  })

  it("keeps data: images", () => {
    expect(render("![dot](data:image/png;base64,iVBORw0KGgo=)")).toContain("<img")
  })

  it("neutralises raw HTML images", () => {
    expect(render('see <img src="https://evil.example/c.png"> here')).not.toMatch(/<img/i)
  })

  it("strips remote attributes in the sanitiser hook", () => {
    const attributes: Record<string, string> = { src: "//evil.example/x.png" }
    RemoteImage.enforceOnElement({
      tagName: "IMG",
      getAttribute: (name) => attributes[name] ?? null,
      removeAttribute: (name) => {
        delete attributes[name]
      },
      setAttribute: (name, value) => {
        attributes[name] = value
      },
    })
    expect(attributes).toEqual({ "data-remote-image": "evil.example" })
  })
})
