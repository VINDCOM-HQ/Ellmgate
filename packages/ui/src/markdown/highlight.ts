import { getSharedHighlighter } from "@pierre/diffs"
import { type BundledLanguage, bundledLanguages } from "shiki"
import { SYNTAX_THEME } from "../diff-render/syntax-theme"
import { escapeAttribute } from "./links"
import { shellLanguage } from "./enhance"

const HTML_CODE_BLOCK = /<pre><code(?:\s+class="language-([^"]*)")?>([\s\S]*?)<\/code><\/pre>/g
const ENTITIES: Readonly<Record<string, string>> = {
  "&lt;": "<",
  "&gt;": ">",
  "&amp;": "&",
  "&quot;": '"',
  "&#39;": "'",
}

function isBundledLanguage(name: string): name is BundledLanguage {
  return name in bundledLanguages
}

function decodeEntities(text: string): string {
  return text.replace(/&(?:lt|gt|amp|quot|#39);/g, (entity) => ENTITIES[entity] ?? entity)
}

export async function highlightCode(code: string, language?: string): Promise<string> {
  if (language === "mermaid") return `<pre class="mermaid" data-mermaid-src="1">${escapeAttribute(code)}</pre>`
  const highlighter = await getSharedHighlighter({ themes: [SYNTAX_THEME], langs: [] })
  const requested = language ?? ""
  const lang = isBundledLanguage(requested) ? requested : "text"
  if (lang !== "text" && !highlighter.getLoadedLanguages().includes(lang)) await highlighter.loadLanguage(lang)
  const shell = shellLanguage(requested)
  return highlighter.codeToHtml(code, {
    lang,
    theme: SYNTAX_THEME,
    tabindex: false,
    transformers: shell ? [{ pre: (node) => { node.properties["data-shell-language"] = shell } }] : [],
  })
}

export async function highlightHtmlCodeBlocks(html: string): Promise<string> {
  const blocks = [...html.matchAll(HTML_CODE_BLOCK)]
  if (blocks.length === 0) return html
  const rendered = await Promise.all(blocks.map((block) => highlightCode(decodeEntities(block[2] ?? ""), block[1])))
  let index = 0
  return html.replace(HTML_CODE_BLOCK, () => rendered[index++] ?? "")
}
