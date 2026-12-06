import { createEffect, createSignal, For, type JSX, Show } from "solid-js"
import { Icon, type IconName } from "../display/icon"
import { Expander } from "../layout/expander"

export type ToolHeading = {
  label: string
  detail?: string
  tags?: string[]
  trailing?: JSX.Element
  labelClass?: string
  detailClass?: string
  tagClass?: string
}

export type ToolDisclosure = {
  summaryOnly?: boolean
  startOpen?: boolean
  expand?: boolean
  pinnedOpen?: boolean
}

export type ToolCardProps = ToolDisclosure & {
  glyph: IconName
  heading: JSX.Element | ToolHeading
  children?: JSX.Element
  onDetailClick?(): void
}

const isNode = (value: object) => typeof Node !== "undefined" && value instanceof Node

function isHeadingRecord(value: ToolCardProps["heading"]): value is ToolHeading {
  if (typeof value !== "object" || value === null || Array.isArray(value) || isNode(value)) return false
  return "label" in value && typeof value.label === "string"
}

const extraClass = (name: string | undefined) => ({ [name ?? ""]: Boolean(name) })

function StructuredHeading(props: { heading: ToolHeading; onDetailClick?: () => void }) {
  const openDetail = (event: MouseEvent) => {
    const follow = props.onDetailClick
    if (!follow) return
    event.stopPropagation()
    follow()
  }
  return (
    <div data-slot="call-heading">
      <div data-slot="call-heading-main">
        <span data-slot="call-title" classList={extraClass(props.heading.labelClass)}>
          {props.heading.label}
        </span>
        <Show when={props.heading.detail}>
          <span
            data-slot="call-subtitle"
            data-clickable={props.onDetailClick ? "" : undefined}
            classList={extraClass(props.heading.detailClass)}
            onClick={openDetail}
          >
            {props.heading.detail}
          </span>
        </Show>
        <For each={props.heading.tags ?? []}>
          {(tag) => (
            <span data-slot="call-arg" classList={extraClass(props.heading.tagClass)}>
              {tag}
            </span>
          )}
        </For>
      </div>
      {props.heading.trailing}
    </div>
  )
}

function HeadingArea(props: { heading: ToolCardProps["heading"]; onDetailClick?: () => void }) {
  const record = (): ToolHeading | undefined => {
    const heading = props.heading
    return isHeadingRecord(heading) ? heading : undefined
  }
  const custom = (): JSX.Element => {
    const heading = props.heading
    return isHeadingRecord(heading) ? undefined : heading
  }
  return (
    <div data-slot="call-info">
      <Show when={record()} fallback={custom()}>
        {(heading) => <StructuredHeading heading={heading()} onDetailClick={props.onDetailClick} />}
      </Show>
    </div>
  )
}

export function ToolCard(props: ToolCardProps) {
  const [open, setOpen] = createSignal(props.startOpen === true)
  createEffect(() => {
    if (props.expand) setOpen(true)
  })
  const toggle = (next: boolean) => {
    if (next || !props.pinnedOpen) setOpen(next)
  }
  const hasBody = () => Boolean(props.children) && !props.summaryOnly

  return (
    <Expander open={open()} onOpenChange={toggle}>
      <Expander.Trigger>
        <div data-component="call-head">
          <div data-slot="call-head-body">
            <Icon size="sm" name={props.glyph} />
            <HeadingArea heading={props.heading} onDetailClick={props.onDetailClick} />
          </div>
          <Show when={hasBody() && !props.pinnedOpen}>
            <Expander.Chevron />
          </Show>
        </div>
      </Expander.Trigger>
      <Show when={hasBody()}>
        <Expander.Content>{props.children}</Expander.Content>
      </Show>
    </Expander>
  )
}

export function FallbackToolCard(props: { name: string; summaryOnly?: boolean }) {
  return <ToolCard summaryOnly={props.summaryOnly} glyph="mcp" heading={{ label: props.name }} />
}
