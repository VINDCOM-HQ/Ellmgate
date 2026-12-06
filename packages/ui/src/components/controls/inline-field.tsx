import { type ComponentProps, splitProps } from "solid-js"

export type InlineFieldProps = ComponentProps<"input"> & {
  inlineSize?: string
}

export function InlineField(props: InlineFieldProps) {
  const [own, inputAttrs] = splitProps(props, ["inlineSize"])
  return <input {...inputAttrs} data-component="inline-field" style={{ width: own.inlineSize }} />
}
