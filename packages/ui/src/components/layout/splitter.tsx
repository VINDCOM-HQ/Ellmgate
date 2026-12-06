import { type JSX, splitProps } from "solid-js"
import { mergeClassList } from "../../primitives/class-list"

type Axis = { readonly direction: "horizontal" | "vertical"; readonly edge: "start" | "end" }

type ResizeBounds = { size: number; min: number; max: number; collapseBelow?: number }

type ResizeCallbacks = { onSizeChange(size: number): void; onCollapse?(): void }

export type SplitterProps = Omit<JSX.HTMLAttributes<HTMLDivElement>, "onResize"> &
  ResizeBounds &
  ResizeCallbacks & { direction: Axis["direction"]; edge?: Axis["edge"] }

export function draggedSize(axis: Axis, origin: number, pointer: number, startSize: number): number {
  const travel = pointer - origin
  return startSize + (axis.edge === "end" ? travel : -travel)
}

function defaultEdge(direction: Axis["direction"]): Axis["edge"] {
  return direction === "vertical" ? "start" : "end"
}

export function Splitter(props: SplitterProps) {
  const [own, passthrough] = splitProps(props, [
    "direction",
    "edge",
    "size",
    "min",
    "max",
    "onSizeChange",
    "onCollapse",
    "collapseBelow",
    "class",
    "classList",
  ])
  const axis = (): Axis => ({ direction: own.direction, edge: own.edge ?? defaultEdge(own.direction) })
  const coordinate = (event: MouseEvent) => (own.direction === "horizontal" ? event.clientX : event.clientY)

  const beginDrag = (event: MouseEvent) => {
    event.preventDefault()
    const frozen = axis()
    const origin = coordinate(event)
    const startSize = own.size
    let latest = startSize
    const body = document.body.style
    body.userSelect = "none"
    body.overflow = "hidden"

    const track = (move: MouseEvent) => {
      latest = draggedSize(frozen, origin, coordinate(move), startSize)
      own.onSizeChange(Math.min(own.max, Math.max(own.min, latest)))
    }
    const finish = () => {
      body.userSelect = ""
      body.overflow = ""
      document.removeEventListener("mousemove", track)
      document.removeEventListener("mouseup", finish)
      const threshold = own.collapseBelow ?? 0
      if (own.onCollapse && threshold > 0 && latest < threshold) own.onCollapse()
    }
    document.addEventListener("mousemove", track)
    document.addEventListener("mouseup", finish)
  }

  return (
    <div
      {...passthrough}
      data-component="splitter"
      data-direction={own.direction}
      data-edge={axis().edge}
      classList={mergeClassList(own)}
      onMouseDown={beginDrag}
    />
  )
}
