import type { ComponentProps, JSX } from "solid-js"
import { mergeClassList } from "../../primitives/class-list"

export type ShortcutProps = Pick<ComponentProps<"kbd">, "class" | "classList"> & {
  children?: JSX.Element
}

export function Shortcut(props: ShortcutProps) {
  return (
    <kbd data-component="shortcut" classList={mergeClassList(props)}>
      {props.children}
    </kbd>
  )
}
