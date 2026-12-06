import { type ComponentProps, type JSX, Show, splitProps } from "solid-js"
import { mergeClassList } from "../../primitives/class-list"
import type { Scale } from "../../primitives/scale"

export type AvatarProps = ComponentProps<"div"> & {
  name: string
  src?: string
  fill?: string
  ink?: string
  size?: Scale
}

type Palette = Pick<AvatarProps, "src" | "fill" | "ink" | "style">

function paletteStyle(palette: Palette): JSX.CSSProperties {
  const base = typeof palette.style === "object" ? palette.style : {}
  if (palette.src) return { ...base }
  const fill = palette.fill ? { "--avatar-fill": palette.fill } : {}
  const ink = palette.ink ? { "--avatar-ink": palette.ink } : {}
  return { ...base, ...fill, ...ink }
}

const initialOf = (name: string) => name.charAt(0)

export function Avatar(props: AvatarProps) {
  const [own, divAttrs] = splitProps(props, ["name", "src", "fill", "ink", "size", "class", "classList", "style"])
  return (
    <div
      {...divAttrs}
      data-component="persona"
      data-size={own.size ?? "md"}
      data-has-image={own.src ? "" : undefined}
      classList={mergeClassList(own)}
      style={paletteStyle(own)}
    >
      <Show when={own.src} fallback={initialOf(own.name)}>
        {(url) => <img data-slot="persona-img" src={url()} alt="" draggable={false} />}
      </Show>
    </div>
  )
}
