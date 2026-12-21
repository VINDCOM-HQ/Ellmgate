import { contentHash } from "@ellmgate-ai/util/content-hash"
import { FileDiff, type FileDiffRenderProps } from "@pierre/diffs"
import { createMediaQuery } from "@solid-primitives/media"
import { createEffect, createMemo, onCleanup, Show, splitProps, type JSX } from "solid-js"
import { mergeClassList } from "../../primitives/class-list"
import { diffRenderOptions, type DiffViewProps, diffHostVars } from "../../diff-render/options"
import { trackHostScheme, syncHostScheme, afterLinesPaint } from "../../diff-render/shadow-host"
import "../../diff-render/syntax-theme"
import { highlightPool } from "../../diff-render/highlight-pool"
import { parsedFilePatch } from "../../diff-render/patch"

export type { DiffViewProps }

type RenderSource<T> = Pick<FileDiffRenderProps<T>, "fileDiff" | "oldFile" | "newFile">
type DiffHostProps<T> = Omit<DiffViewProps<T>, "before" | "after"> & { source: () => RenderSource<T> }

function DiffHost<T>(props: DiffHostProps<T>) {
  let container: HTMLDivElement | undefined
  let view: FileDiff<T> | undefined
  let stopWatching: (() => void) | undefined
  const [own, rendering] = splitProps(props, ["source", "class", "classList", "annotations", "onRendered"])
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
    release()
    host.replaceChildren()
    view = new FileDiff<T>(options, highlightPool(rendering.diffStyle === "split" ? "split" : "unified"))
    view.render({
      ...own.source(),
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

function cachedFile(file: DiffViewProps["before"]) {
  const contents = typeof file?.contents === "string" ? file.contents : ""
  return { ...file, contents, cacheKey: contentHash(contents) }
}

export function Diff<T>(props: DiffViewProps<T>) {
  const [files, rendering] = splitProps(props, ["before", "after"])
  const source = () => ({ oldFile: cachedFile(files.before), newFile: cachedFile(files.after) })
  return <DiffHost {...rendering} source={source} />
}

export function PatchDiff(props: { name: string; patch: string; fallback?: JSX.Element }) {
  const file = createMemo(() => parsedFilePatch(props.name, props.patch))
  return (
    <Show when={file()} fallback={props.fallback}>
      {(fileDiff) => <DiffHost source={() => ({ fileDiff: fileDiff() })} />}
    </Show>
  )
}
