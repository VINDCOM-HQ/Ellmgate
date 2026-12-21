import { contentHash } from "@ellmgate-ai/util/content-hash"
import morphdom from "morphdom"
import { type ComponentProps, createEffect, createResource, createSignal, onCleanup, splitProps } from "solid-js"
import { isServer } from "solid-js/web"
import { useSessionDataMaybe } from "../../providers/session-data"
import { useKitStrings } from "../../providers/kit-strings"
import { useMarkdownParser } from "../../providers/markdown-parser"
import { drawDiagrams, listenForCodeCopy, syncTerminalActions, wrapCodeBlocks, type TerminalAction } from "../../markdown/enhance"
import { filePathFromEvent, linkFilePaths } from "../../markdown/file-paths"
import { createRenderCache } from "../../markdown/render-cache"
import { sanitizeMarkdownHtml } from "../../markdown/sanitize"
import { mergeClassList } from "../../primitives/class-list"

export { findFilePathRanges, type FilePathRange } from "../../markdown/file-paths"

const renders = createRenderCache(200)

function keepsLiveCodeBlocks(from: HTMLElement, to: HTMLElement): boolean {
  if (from.isEqualNode(to)) return false
  if (from.dataset.component !== "prose-code") return true
  const before = from.querySelector("pre")
  const after = to.querySelector("pre")
  if (before && after && !before.isEqualNode(after)) morphdom(before, after)
  return false
}

function protectsCopyChrome(node: Node): boolean {
  if (!(node instanceof HTMLElement)) return true
  return node.dataset.slot !== "prose-copy" && node.dataset.component !== "prose-code"
}

type MarkdownSource = {
  text: string
  cacheKey?: string
  class?: string
  classList?: { [name: string]: boolean }
  terminalAction?: TerminalAction
}

export function Markdown(props: ComponentProps<"div"> & MarkdownSource) {
  const [own, passthrough] = splitProps(props, ["text", "cacheKey", "class", "classList", "terminalAction"])
  const parser = useMarkdownParser()
  const i18n = useKitStrings()
  const data = useSessionDataMaybe()
  const [host, setHost] = createSignal<HTMLDivElement>()
  const copyLabels = () => ({ copy: i18n.t("kit.bubble.copy"), copied: i18n.t("kit.bubble.copied") })

  const [html] = createResource(
    () => own.text,
    async (markdown) => {
      if (isServer) return ""
      const fingerprint = contentHash(markdown)
      const key = own.cacheKey ?? fingerprint
      const cached = key && fingerprint ? renders.recall(key, fingerprint) : undefined
      if (cached !== undefined) return cached
      const safe = sanitizeMarkdownHtml(await parser.parse(markdown))
      if (key && fingerprint) renders.remember(key, { fingerprint, html: safe })
      return safe
    },
    { initialValue: "" },
  )

  createEffect(() => {
    const container = host()
    const content = html()
    if (!container || isServer) return
    if (!content) {
      container.replaceChildren()
      return
    }
    const next = document.createElement("div")
    next.innerHTML = content
    if (data?.openFile) linkFilePaths(next)
    wrapCodeBlocks(next, copyLabels())
    morphdom(container, next, {
      childrenOnly: true,
      onBeforeElUpdated: keepsLiveCodeBlocks,
      onBeforeNodeDiscarded: protectsCopyChrome,
    })
    syncTerminalActions(container, () => own.terminalAction)
    void drawDiagrams(container)
  })

  createEffect(() => {
    const container = host()
    if (!container) return
    onCleanup(listenForCodeCopy(container, copyLabels))
  })

  createEffect(() => {
    const container = host()
    const openFile = data?.openFile
    if (!container || !openFile) return
    const open = (event: Event) => {
      const path = filePathFromEvent(event)
      if (!path) return
      event.preventDefault()
      openFile(path)
    }
    const openWithKey = (event: KeyboardEvent) => {
      if (event.key === "Enter" || event.key === " ") open(event)
    }
    container.addEventListener("click", open)
    container.addEventListener("keydown", openWithKey)
    onCleanup(() => {
      container.removeEventListener("click", open)
      container.removeEventListener("keydown", openWithKey)
    })
  })

  return <div {...passthrough} ref={setHost} data-component="prose" classList={mergeClassList(own)} />
}
