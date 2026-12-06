import { sourceLines, type SourceLine } from "./line-text"
import { shellCommentSpans } from "./shell-lexer"
import { spanOf, uniqueSpans, type CommentSpan } from "./span"

const SHELL_SECTIONS: ReadonlySet<string> = new Set([
  "prep",
  "conf",
  "generate_buildrequires",
  "build",
  "install",
  "check",
  "clean",
  "pre",
  "post",
  "preun",
  "postun",
  "pretrans",
  "posttrans",
  "preuntrans",
  "postuntrans",
  "verify",
  "triggerprein",
  "triggerin",
  "triggerun",
  "triggerpostun",
  "filetriggerin",
  "filetriggerun",
  "filetriggerpostun",
  "transfiletriggerin",
  "transfiletriggerun",
  "transfiletriggerpostun",
])
const OTHER_SECTIONS: ReadonlySet<string> = new Set([
  "description",
  "package",
  "files",
  "changelog",
  "patchlist",
  "sourcelist",
])
const SECTION_HEADER = /^%([a-z_]+)(?:\s+(.*))?$/
const LINE_COMMENT = /^[ \t]*(?:#|%dnl(?:\s|$))/
const NON_SHELL_INTERPRETER = /(?:^|\s)-p\s+(?!\/bin\/(?:ba)?sh\b)\S+/

type Section = { readonly shell: boolean; readonly lines: SourceLine[] }

function headerOf(text: string): { readonly name: string; readonly args: string } | null {
  const match = SECTION_HEADER.exec(text.trimEnd())
  const name = match?.[1]
  if (!name || !(SHELL_SECTIONS.has(name) || OTHER_SECTIONS.has(name))) return null
  return { name, args: match[2] ?? "" }
}

function sectionsOf(lines: readonly SourceLine[]): readonly Section[] {
  const sections: Section[] = [{ shell: false, lines: [] }]
  for (const line of lines) {
    const header = headerOf(line.text)
    if (header) {
      const shell = SHELL_SECTIONS.has(header.name) && !NON_SHELL_INTERPRETER.test(header.args)
      sections.push({ shell, lines: [] })
    } else {
      sections.at(-1)?.lines.push(line)
    }
  }
  return sections
}

function lineComments(src: string, lines: readonly SourceLine[]): CommentSpan[] {
  return lines.flatMap((line) => {
    const match = LINE_COMMENT.exec(line.text)
    if (!match) return []
    const start = line.start + match[0].length - match[0].trimStart().length
    return [spanOf(src, start, line.start + line.text.length)]
  })
}

function shellComments(src: string, section: Section): CommentSpan[] {
  const first = section.lines[0]
  const last = section.lines.at(-1)
  if (!section.shell || !first || !last) return []
  const body = src.slice(first.start, last.start + last.text.length)
  return shellCommentSpans(body).map((span) => spanOf(src, first.start + span.start, first.start + span.end))
}

export function rpmSpecCommentSpans(src: string): CommentSpan[] {
  const lines = sourceLines(src)
  const sections = sectionsOf(lines)
  return uniqueSpans([...lineComments(src, lines), ...sections.flatMap((section) => shellComments(src, section))])
}
