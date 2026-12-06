import type { Component } from "solid-js"

type Marker = { readonly component?: string; readonly slot?: string }

export function slotted<P extends object>(Part: Component<P>, marker: Marker): Component<P> {
  return (props) => <Part {...props} data-component={marker.component} data-slot={marker.slot} />
}
