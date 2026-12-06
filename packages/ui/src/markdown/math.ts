import katex from "katex"

const VERBATIM_BLOCK = /(<(?:pre|code|kbd)\b[^>]*>[\s\S]*?<\/(?:pre|code|kbd)>)/gi
const DISPLAY_MATH = /\$\$([\s\S]*?)\$\$/g
const INLINE_MATH = /(?<!\$)\$(?!\$)((?:[^$\\]|\\.)+?)\$(?!\$)/g

function typeset(source: string, displayMode: boolean, original: string): string {
  try {
    return katex.renderToString(source, { displayMode, throwOnError: false })
  } catch {
    return original
  }
}

function typesetText(text: string): string {
  return text
    .replace(DISPLAY_MATH, (whole, source: string) => typeset(source, true, whole))
    .replace(INLINE_MATH, (whole, source: string) => typeset(source, false, whole))
}

export function typesetMath(html: string): string {
  return html
    .split(VERBATIM_BLOCK)
    .map((segment, index) => (index % 2 === 1 ? segment : typesetText(segment)))
    .join("")
}
