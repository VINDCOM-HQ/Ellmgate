import { type Accessor, createEffect, createSignal, type JSX, onCleanup, Show } from "solid-js"
import { useKitStrings } from "../../providers/kit-strings"
import { scrollOffsetFor } from "../../primitives/list-model"

export type PickerFooter = {
  class?: string
  render(): JSX.Element
}

function rowWithKey(viewport: HTMLElement, key: string): HTMLElement | undefined {
  const rows = viewport.querySelectorAll<HTMLElement>('[data-slot="picker-row"][data-key]')
  return Array.from(rows).find((row) => row.dataset.key === key)
}

export function centreRow(viewport: HTMLElement, key: string) {
  const row = rowWithKey(viewport, key)
  if (!row) return
  const frame = viewport.getBoundingClientRect()
  const rect = row.getBoundingClientRect()
  viewport.scrollTop = scrollOffsetFor(
    {
      top: frame.top,
      height: viewport.clientHeight,
      scrollTop: viewport.scrollTop,
      scrollHeight: viewport.scrollHeight,
    },
    { top: rect.top, height: rect.height },
    "center",
  )
}

export function GroupHeading(props: { category: string; viewport: Accessor<HTMLDivElement | undefined> }) {
  const [stuck, setStuck] = createSignal(false)
  const [heading, setHeading] = createSignal<HTMLDivElement>()
  createEffect(() => {
    const viewport = props.viewport()
    const node = heading()
    if (!viewport || !node) return
    const measure = () => {
      const offset = node.getBoundingClientRect().top - viewport.getBoundingClientRect().top
      setStuck(offset <= 1 && viewport.scrollTop > 0)
    }
    viewport.addEventListener("scroll", measure, { passive: true })
    measure()
    onCleanup(() => viewport.removeEventListener("scroll", measure))
  })
  return (
    <div ref={setHeading} data-slot="picker-group-head" data-stuck={stuck()}>
      {props.category}
    </div>
  )
}

function FilteredEmpty(props: { query: string }) {
  const { t } = useKitStrings()
  const suffix = () => t("kit.picker.nothingForEnd")
  return (
    <>
      <span>{t("kit.picker.nothingFor")}</span>
      <span data-slot="picker-filter">&quot;{props.query}&quot;</span>
      <Show when={suffix()}>
        <span>{suffix()}</span>
      </Show>
    </>
  )
}

export function EmptyNote(props: { loading: boolean; query: string; loadingText?: string; emptyText?: string }) {
  const { t } = useKitStrings()
  const message = (): JSX.Element => {
    if (props.loading) return props.loadingText ?? t("kit.picker.loading")
    if (props.emptyText) return props.emptyText
    if (props.query) return <FilteredEmpty query={props.query} />
    return t("kit.picker.nothing")
  }
  return (
    <div data-slot="picker-empty">
      <div data-slot="picker-note">{message()}</div>
    </div>
  )
}

export function FooterRow(props: { footer: PickerFooter | undefined }) {
  return (
    <Show when={props.footer}>
      {(footer) => (
        <div data-slot="picker-row-add" classList={{ [footer().class ?? ""]: Boolean(footer().class) }}>
          {footer().render()}
        </div>
      )}
    </Show>
  )
}
