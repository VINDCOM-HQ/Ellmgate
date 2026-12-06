import { describe, expect, test } from "bun:test"
import { typesetMath } from "./math"

describe("typesetMath", () => {
  test("renders inline and display maths", () => {
    const html = typesetMath("<p>Area $a^2$ and $$b^2$$</p>")
    expect(html).toContain("katex")
    expect(html).not.toContain("$a^2$")
    expect(html).toContain("katex-display")
  })

  test("leaves code and kbd untouched", () => {
    const html = "<pre><code>$x$</code></pre><kbd>$y$</kbd>"
    expect(typesetMath(html)).toBe(html)
  })

  test("ignores lone dollar signs", () => {
    expect(typesetMath("<p>costs $5 today</p>")).toBe("<p>costs $5 today</p>")
  })
})
