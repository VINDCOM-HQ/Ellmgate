import { File, type FileContents, type FileOptions, type LineAnnotation } from "@pierre/diffs"
import { createEffect, createSignal, onCleanup, onMount, Show, splitProps } from "solid-js"
import { type ClassInput, mergeClassList } from "../../primitives/class-list"
import { diffRenderOptions, diffHostVars } from "../../diff-render/options"
import { trackHostScheme, syncHostScheme, diffShadowRoot, afterLinesPaint } from "../../diff-render/shadow-host"
import "../../diff-render/syntax-theme"
import { highlightPool } from "../../diff-render/highlight-pool"
import {
  clearMatches,
  type FindTarget,
  findTextRanges,
  markFindTargetShowing,
  markFindTargetUsed,
  paintMatches,
  registerFindTarget,
  wrapIndex,
} from "./code-find"
import { GlyphButton } from "../controls/glyph-button"

type Direction = 1 | -1

export type CodeProps<T = undefined> = FileOptions<T> &
  ClassInput & {
    file: FileContents
    annotations?: Array<LineAnnotation<T>>
    onRendered?(): void
  }

type FindBarProps = {
  query: string
  position: number
  total: number
  inputRef(element: HTMLInputElement): void
  onQuery(value: string): void
  onStep(direction: Direction): void
  onClose(): void
}

function FindBar(props: FindBarProps) {
  const actions: Record<string, (event: KeyboardEvent) => void> = {
    Escape: () => props.onClose(),
    Enter: (event) => props.onStep(event.shiftKey ? -1 : 1),
  }
  const onKeyDown = (event: KeyboardEvent) => {
    const action = actions[event.key]
    if (!action) return
    event.preventDefault()
    action(event)
  }
  return (
    <div data-slot="code-find" role="search">
      <input
        ref={props.inputRef}
        data-slot="code-find-input"
        placeholder="Find"
        value={props.query}
        onInput={(event) => props.onQuery(event.currentTarget.value)}
        onKeyDown={onKeyDown}
      />
      <span data-slot="code-find-count">{props.total ? `${props.position + 1}/${props.total}` : "0/0"}</span>
      <GlyphButton
        glyph="arrow-up"
        size="sm"
        look="quiet"
        aria-label="Previous match"
        disabled={!props.total}
        onClick={() => props.onStep(-1)}
      />
      <GlyphButton
        glyph="chevron-down"
        size="sm"
        look="quiet"
        aria-label="Next match"
        disabled={!props.total}
        onClick={() => props.onStep(1)}
      />
      <GlyphButton glyph="close-small" size="sm" look="quiet" aria-label="Close search" onClick={props.onClose} />
    </div>
  )
}

export function Code<T>(props: CodeProps<T>) {
  const el: { frame?: HTMLDivElement; surface?: HTMLDivElement; input?: HTMLInputElement } = {}
  const live: { view?: File<T>; unwatch?: () => void } = {}
  const [own, rendering] = splitProps(props, ["file", "class", "classList", "annotations", "onRendered"])
  const [finding, setFinding] = createSignal(false)
  const [needle, setNeedle] = createSignal("")
  const [position, setPosition] = createSignal(0)
  const [matches, setMatches] = createSignal<Range[]>([])

  const refreshMatches = (reveal: boolean) => {
    const root = el.surface ? diffShadowRoot(el.surface) : undefined
    const found = root && finding() ? findTextRanges(root, needle()) : []
    const current = wrapIndex(position(), found.length)
    setMatches(found)
    setPosition(current)
    paintMatches(found, current)
    if (reveal) found[current]?.startContainer.parentElement?.scrollIntoView({ block: "center" })
  }

  const step = (direction: Direction) => {
    setPosition((index) => wrapIndex(index + direction, matches().length))
    paintMatches(matches(), position())
    matches()[position()]?.startContainer.parentElement?.scrollIntoView({ block: "center" })
  }

  const focusFrame = () => el.frame?.focus({ preventScroll: true })

  const dismissFind = () => {
    setFinding(false)
    clearMatches()
    focusFrame()
  }

  const revealFind = () => {
    refreshMatches(true)
    el.input?.focus()
    el.input?.select()
  }

  const target: FindTarget = {
    element: () => el.frame,
    isOpen: finding,
    step,
    close: dismissFind,
    open: () => {
      markFindTargetShowing(target)
      setFinding(true)
      requestAnimationFrame(revealFind)
    },
  }

  onMount(() => onCleanup(registerFindTarget(target)))

  const release = () => {
    live.unwatch?.()
    live.view?.cleanUp()
    live.view = undefined
  }

  createEffect(() => {
    const host = el.surface
    if (!host) return
    const contents = typeof own.file.contents === "string" ? own.file.contents : ""
    release()
    host.replaceChildren()
    const view = new File<T>({ ...diffRenderOptions("unified"), ...rendering }, highlightPool("unified"))
    live.view = view
    view.render({ file: { ...own.file, contents }, lineAnnotations: own.annotations, containerWrapper: host })
    syncHostScheme(host)
    live.unwatch = afterLinesPaint(host, () => {
      if (finding()) refreshMatches(false)
      own.onRendered?.()
    })
  })

  trackHostScheme(() => el.surface)
  onCleanup(release)

  return (
    <div
      ref={(node) => (el.frame = node)}
      data-component="code-view"
      style={diffHostVars}
      classList={mergeClassList(own)}
      tabIndex={0}
      onPointerDown={() => {
        markFindTargetUsed(target)
        focusFrame()
      }}
      onFocus={() => markFindTargetUsed(target)}
    >
      <Show when={finding()}>
        <FindBar
          query={needle()}
          position={position()}
          total={matches().length}
          inputRef={(node) => (el.input = node)}
          onQuery={(value) => {
            setNeedle(value)
            setPosition(0)
            refreshMatches(true)
          }}
          onStep={step}
          onClose={dismissFind}
        />
      </Show>
      <div ref={(node) => (el.surface = node)} />
    </div>
  )
}
