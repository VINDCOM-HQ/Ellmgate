import { marked } from "marked"
import markedKatex from "marked-katex-extension"
import markedShiki from "marked-shiki"
import { RemoteImage } from "../components/files/remote-image"
import { highlightCode, highlightHtmlCodeBlocks } from "../markdown/highlight"
import { externalLinkHtml } from "../markdown/links"
import { typesetMath } from "../markdown/math"
import { defineScopedContext } from "./scoped-context"

export type HostMarkdownRenderer = (markdown: string) => Promise<string>

export type MarkdownParser = { parse(markdown: string): string | Promise<string> }

function inBrowserParser(): MarkdownParser {
  return marked.use(
    {
      renderer: {
        image: ({ href, title, text }) => RemoteImage.imageHtml(href, text, title),
        link: ({ href, title, text }) => externalLinkHtml(href, text, title),
      },
    },
    markedKatex({ throwOnError: false, nonStandard: true }),
    markedShiki({ highlight: (code, lang) => highlightCode(code, lang) }),
  )
}

function hostParser(render: HostMarkdownRenderer): MarkdownParser {
  return {
    parse: async (markdown) => highlightHtmlCodeBlocks(typesetMath(await render(markdown))),
  }
}

const markdownParser = defineScopedContext({
  label: "Markdown parser",
  build: (props: { hostRenderer?: HostMarkdownRenderer }): MarkdownParser =>
    props.hostRenderer ? hostParser(props.hostRenderer) : inBrowserParser(),
})

export const MarkdownParserProvider = markdownParser.Provider
export const useMarkdownParser = markdownParser.use
