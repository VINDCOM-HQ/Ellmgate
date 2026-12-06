import type { DiffLineAnnotation, FileContents, FileDiffOptions } from "@pierre/diffs"
import type { JSX } from "solid-js"
import { SYNTAX_THEME } from "./syntax-theme"

type LayoutChoice = FileDiffOptions<unknown>["diffStyle"]

export type DiffViewProps<T = undefined> = FileDiffOptions<T> & {
  before: FileContents
  after: FileContents
  annotations?: Array<DiffLineAnnotation<T>>
  onRendered?(): void
  class?: string
  classList?: JSX.CustomAttributes<HTMLDivElement>["classList"]
}

const ROW_HEIGHT = "24px"
const LONG_LINE = 1000

const rule = (selector: string, declarations: readonly string[]) => `${selector} { ${declarations.join("; ")}; }`
const scoped = (selector: string) => `[data-diffs-header] ${selector}, [data-diffs] ${selector}`
const highlight = (name: string, strength: number) =>
  rule(`::highlight(${name})`, [`background: color-mix(in srgb, var(--warning) ${strength}%, transparent)`])

const shadowStyles = [
  rule("[data-diffs]", [
    "--diffs-addition-base: var(--diff-add)",
    "--diffs-deletion-base: var(--diff-delete)",
    "--diffs-modified-base: var(--warning)",
    "--diffs-bg-selection-text: color-mix(in srgb, var(--primary) 24%, transparent)",
  ]),
  rule("[data-diffs] ::selection", ["background: var(--diffs-bg-selection-text)"]),
  highlight("ellmgate-find", 30),
  highlight("ellmgate-find-current", 60),
  rule(scoped("[data-separator-wrapper]"), ["margin: 0 !important", "border-radius: 0 !important"]),
  rule(scoped("[data-separator-content]"), [`height: ${ROW_HEIGHT} !important`]),
  rule(scoped("[data-column-number]"), ["background: var(--inset)", "cursor: default !important"]),
  rule(scoped("[data-code]"), ["overflow-x: auto !important"]),
].join("\n")

export function diffRenderOptions(diffStyle: LayoutChoice = "unified") {
  return {
    theme: SYNTAX_THEME,
    themeType: "system",
    diffStyle,
    diffIndicators: "bars",
    overflow: "wrap",
    lineDiffType: diffStyle === "split" ? "word-alt" : "none",
    expansionLineCount: 20,
    maxLineDiffLength: LONG_LINE,
    maxLineLengthForHighlighting: LONG_LINE,
    disableFileHeader: true,
    disableLineNumbers: false,
    disableBackground: false,
    unsafeCSS: shadowStyles,
  } as const
}

export const diffHostVars = {
  "--diffs-font-family": "var(--type-mono)",
  "--diffs-header-font-family": "var(--type-sans)",
  "--diffs-font-size": "var(--type-sm)",
  "--diffs-line-height": ROW_HEIGHT,
  "--diffs-tab-size": 2,
  "--diffs-gap-block": 0,
  "--diffs-min-number-column-width": "4ch",
}
