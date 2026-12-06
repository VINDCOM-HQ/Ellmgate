import { contentHash } from "@ellmgate-ai/util/content-hash"
import { FileDiff } from "@pierre/diffs"
import { createMediaQuery } from "@solid-primitives/media"
import { createEffect, onCleanup, splitProps } from "solid-js"
import { mergeClassList } from "../../primitives/class-list"
import { diffRenderOptions, type DiffViewProps, diffHostVars } from "../../diff-render/options"
import { trackHostScheme, syncHostScheme, afterLinesPaint } from "../../diff-render/shadow-host"
import "../../diff-render/syntax-theme"
import { highlightPool } from "../../diff-render/highlight-pool"

export type { DiffViewProps }

function textOf(contents: unknown): string {
  return typeof contents === "string" ? contents : ""
}

export function Diff<T>(props: DiffViewProps<T>) {
  let container: HTMLDivElement | undefined
  let view: FileDiff<T> | undefined
  let stopWatching: (() => void) | undefined
  const [own, rendering] = splitProps(props, ["before", "after", "class", "classList", "annotations", "onRendered"])
  const narrow = createMediaQuery("(max-width: 640px)")

  const release = () => {
    stopWatching?.()
    view?.cleanUp()
    view = undefined
  }

  createEffect(() => {
    const host = container
    if (!host) return
    const options = {
      ...diffRenderOptions(rendering.diffStyle),
      ...rendering,
      ...(narrow() ? { disableLineNumbers: true } : {}),
    }
    const before = textOf(own.before?.contents)
    const after = textOf(own.after?.contents)
    release()
    host.replaceChildren()
    view = new FileDiff<T>(options, highlightPool(rendering.diffStyle === "split" ? "split" : "unified"))
    view.render({
      oldFile: { ...own.before, contents: before, cacheKey: contentHash(before) },
      newFile: { ...own.after, contents: after, cacheKey: contentHash(after) },
      lineAnnotations: own.annotations,
      containerWrapper: host,
    })
    syncHostScheme(host)
    stopWatching = afterLinesPaint(host, () => own.onRendered?.())
  })

  trackHostScheme(() => container)
  onCleanup(release)

  return <div ref={container} data-component="diff-view" style={diffHostVars} classList={mergeClassList(own)} />
}
