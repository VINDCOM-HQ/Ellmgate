import type { ComponentProps } from "solid-js"
import { mergeClassList } from "../../primitives/class-list"

export function Spinner(props: {
  class?: string
  classList?: ComponentProps<"svg">["classList"]
  style?: ComponentProps<"svg">["style"]
}) {
  return (
    <svg
      data-component="loader"
      viewBox="0 0 16 16"
      fill="none"
      role="progressbar"
      aria-busy="true"
      classList={mergeClassList(props)}
      style={props.style}
    >
      <circle data-slot="loader-track" cx="8" cy="8" r="6" stroke-width="2" />
      <circle data-slot="loader-arc" cx="8" cy="8" r="6" stroke-width="2" pathLength="100" />
    </svg>
  )
}
