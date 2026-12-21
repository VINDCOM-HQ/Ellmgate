import { type ComponentProps, type JSX, splitProps } from "solid-js"
import { mergeClassList } from "../../primitives/class-list"

const HEX_COLOUR = /^#[0-9a-fA-F]{6}$/

export function agentHexColor(value: unknown): string | undefined {
  return typeof value === "string" && HEX_COLOUR.test(value) ? value : undefined
}

export type AgentDotProps = Omit<ComponentProps<"span">, "color" | "style"> & {
  color?: string | null
  fallback?: string
}

function fillStyle(color: string | null | undefined, fallback: string | undefined): JSX.CSSProperties {
  const fill = agentHexColor(color) ?? fallback
  return fill ? { "--agent-dot-fill": fill } : {}
}

export function AgentDot(props: AgentDotProps) {
  const [own, spanAttrs] = splitProps(props, ["color", "fallback", "class", "classList"])
  return (
    <span
      {...spanAttrs}
      data-component="agent-dot"
      aria-hidden="true"
      classList={mergeClassList(own)}
      style={fillStyle(own.color, own.fallback)}
    />
  )
}
