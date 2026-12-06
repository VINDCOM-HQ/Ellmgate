export namespace CommandTemplate {
  export const ARGUMENTS = "$ARGUMENTS"

  export type Segment =
    | { readonly kind: "text"; readonly text: string }
    | { readonly kind: "shell"; readonly command: string }

  export interface Placeholders {
    readonly arguments: boolean
    readonly positions: readonly number[]
  }

  const ARGS_PATTERN = /\[Image\p{White_Space}+\p{Nd}+\]|"[^"]*"|'[^']*'|[^\p{White_Space}"']+/giu
  const POSITIONAL_PATTERN = /\$(\p{Nd}+)/gu
  const SHELL_BLOCK_PATTERN = /!`([^`]+)`/g
  const ASCII_POSITION = /^[0-9]+$/
  const BLANK = /^\p{White_Space}*$/u
  const LARGEST_POSITION = 18_446_744_073_709_551_615n
  const LISTED_POSITIONS = 9

  function trimQuotes(value: string): string {
    const start = value.startsWith('"') || value.startsWith("'") ? value.slice(1) : value
    return start.endsWith('"') || start.endsWith("'") ? start.slice(0, -1) : start
  }

  function readable(digits: string): boolean {
    return ASCII_POSITION.test(digits) && BigInt(digits) <= LARGEST_POSITION
  }

  function position(digits: string): number {
    return readable(digits) ? Number(digits) : 0
  }

  export function parseArgs(argumentsText: string): string[] {
    return Array.from(argumentsText.matchAll(ARGS_PATTERN), (match) => trimQuotes(match[0]))
  }

  export function placeholders(template: string): Placeholders {
    const numbers = Array.from(template.matchAll(POSITIONAL_PATTERN), (match) => match[1] ?? "")
      .filter(readable)
      .map((digits) => Number(digits))
    return {
      arguments: template.includes(ARGUMENTS),
      positions: [...new Set(numbers)].sort((a, b) => a - b),
    }
  }

  export function takesArguments(template: string): boolean {
    const found = placeholders(template)
    return found.arguments || found.positions.length > 0
  }

  export function argumentUsage(template: string): string {
    const found = placeholders(template)
    const last = found.positions.filter((index) => index > 0).at(-1) ?? 0
    if (last > LISTED_POSITIONS) return `<arg1> … <arg${last}…>`
    if (last > 0) {
      return Array.from({ length: last }, (_, offset) =>
        offset + 1 === last ? `<arg${offset + 1}…>` : `<arg${offset + 1}>`,
      ).join(" ")
    }
    return found.arguments ? "<text>" : ""
  }

  export function hintUsage(hints: readonly string[]): string {
    return argumentUsage(hints.join(" "))
  }

  export function usage(name: string, template: string): string {
    const argumentsPart = argumentUsage(template)
    return argumentsPart === "" ? `/${name}` : `/${name} ${argumentsPart}`
  }

  function substituteSegment(segment: string, args: readonly string[], argumentsText: string, last: number): string {
    const positional = segment.replace(POSITIONAL_PATTERN, (_match, digits: string) => {
      const index = position(digits)
      if (index === 0 || index > args.length) return ""
      return index === last ? args.slice(index - 1).join(" ") : (args[index - 1] ?? "")
    })
    return positional.split(ARGUMENTS).join(argumentsText)
  }

  function appendUnused(rendered: string, argumentsText: string, found: Placeholders): string {
    if (found.positions.length === 0 && !found.arguments && !BLANK.test(argumentsText)) {
      return `${rendered}\n\n${argumentsText}`
    }
    return rendered
  }

  function lastPosition(found: Placeholders): number {
    return found.positions.at(-1) ?? 0
  }

  export function substitute(template: string, argumentsText: string): string {
    const found = placeholders(template)
    const args = parseArgs(argumentsText)
    return appendUnused(substituteSegment(template, args, argumentsText, lastPosition(found)), argumentsText, found)
  }

  export function preview(template: string, argumentsText: string): Segment[] {
    const found = placeholders(template)
    const args = parseArgs(argumentsText)
    const last = lastPosition(found)
    const blocks = Array.from(template.matchAll(SHELL_BLOCK_PATTERN))
    const pieces = blocks.reduce<{ readonly cursor: number; readonly segments: readonly Segment[] }>(
      (state, block) => ({
        cursor: block.index + block[0].length,
        segments: [
          ...state.segments,
          {
            kind: "text",
            text: substituteSegment(template.slice(state.cursor, block.index), args, argumentsText, last),
          },
          { kind: "shell", command: block[1] ?? "" },
        ],
      }),
      { cursor: 0, segments: [] },
    )
    const tail = substituteSegment(template.slice(pieces.cursor), args, argumentsText, last)
    const appended = appendUnused(tail, argumentsText, found)
    return [...pieces.segments, { kind: "text" as const, text: appended }].filter(
      (segment) => segment.kind === "shell" || segment.text !== "",
    )
  }
}
