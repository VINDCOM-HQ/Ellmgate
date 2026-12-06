import { type JSX, splitProps } from "solid-js"
import { mergeClassList } from "../../primitives/class-list"
import { iconSet } from "../display/icon-set"
import { fileGlyph } from "./file-kind"

export type FileGlyphProps = JSX.SvgSVGAttributes<SVGSVGElement> & {
  path: string
  folder?: boolean
  open?: boolean
}

export function FileGlyph(props: FileGlyphProps) {
  const [own, svgAttrs] = splitProps(props, ["path", "folder", "open", "class", "classList"])
  const glyph = () => fileGlyph(own.path, own.folder ? "directory" : "file", own.open === true)
  return (
    <svg
      {...svgAttrs}
      data-component="file-glyph"
      data-glyph={glyph()}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.75"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      classList={mergeClassList(own)}
      innerHTML={iconSet[glyph()]}
    />
  )
}
