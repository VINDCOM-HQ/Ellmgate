import { type ComponentProps, splitProps } from "solid-js"
import { mergeClassList } from "../../primitives/class-list"

export type ProgressRingProps = Pick<ComponentProps<"svg">, "class" | "classList" | "style"> & {
  percent: number
  diameter?: number
  thickness?: number
}

const VIEWBOX = 16
const CENTRE = VIEWBOX / 2

export function clampPercent(value: number): number {
  return Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0
}

export function ProgressRing(props: ProgressRingProps) {
  const [own, svgAttrs] = splitProps(props, ["percent", "diameter", "thickness", "class", "classList"])
  const thickness = () => own.thickness ?? 3
  const radius = () => CENTRE - thickness() / 2
  const diameter = () => own.diameter ?? VIEWBOX
  const ring = () => ({ cx: CENTRE, cy: CENTRE, r: radius(), "stroke-width": thickness() })
  return (
    <svg
      {...svgAttrs}
      data-component="ring-meter"
      width={diameter()}
      height={diameter()}
      viewBox={`0 0 ${VIEWBOX} ${VIEWBOX}`}
      fill="none"
      classList={mergeClassList(own)}
    >
      <circle data-slot="ring-meter-track" {...ring()} />
      <circle
        data-slot="ring-meter-fill"
        {...ring()}
        pathLength="100"
        stroke-dasharray="100"
        stroke-dashoffset={100 - clampPercent(own.percent)}
      />
    </svg>
  )
}
