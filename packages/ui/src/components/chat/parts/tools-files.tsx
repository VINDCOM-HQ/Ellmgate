import { contentHash } from "@ellmgate-ai/util/content-hash"
import { fileNameOf } from "@ellmgate-ai/util/file-path"
import { createMemo, For, type JSX, Show } from "solid-js"
import { Dynamic } from "solid-js/web"
import { useSessionData } from "../../../providers/session-data"
import { useCodeView } from "../../../providers/renderers"
import { useDiffView } from "../../../providers/renderers"
import { countLabel, type KitStringKey, useKitStrings } from "../../../providers/kit-strings"
import { ToolCard } from "../tool-card"
import { ChangeCount } from "../../files/change-count"
import { defineToolView, type ToolViewProps } from "./renderers"
import type { PatchedFile } from "@ellmgate-ai/sdk"
import { metadataOf } from "../tool-metadata"
import { parentDirOf } from "./shared"
import { textField } from "./tool-input"

const PATCH_ACTIONS: Record<PatchedFile["change"], KitStringKey> = {
  add: "kit.fileChange.created",
  delete: "kit.fileChange.deleted",
  move: "kit.fileChange.moved",
  update: "kit.fileChange.patched",
}

function FileHeading(props: { kind: string; titleKey: KitStringKey; path?: string; actions?: JSX.Element }) {
  const data = useSessionData()
  const i18n = useKitStrings()
  const open = (event: MouseEvent) => {
    const path = props.path
    if (!data.openFile || !path) return
    event.stopPropagation()
    data.openFile(path)
  }
  return (
    <div data-component={`${props.kind}-head`}>
      <div data-slot="part-title-area">
        <div data-slot="part-title">
          <span data-slot="part-title-text">{i18n.t(props.titleKey)}</span>
          <span
            data-slot="part-filename"
            classList={{ clickable: Boolean(data.openFile && props.path) }}
            onClick={open}
          >
            {fileNameOf(props.path ?? "")}
          </span>
        </div>
        <Show when={props.path?.includes("/")}>
          <div data-slot="part-path">
            <span data-slot="part-dir">{parentDirOf(props.path)}</span>
          </div>
        </Show>
      </div>
      <div data-slot="part-actions">{props.actions}</div>
    </div>
  )
}

function EditTool(props: ToolViewProps) {
  const renderDiff = useDiffView()
  const path = () => textField(props.input, "filePath")
  const change = () => metadataOf(props.metadata, "edit")?.diffStats
  return (
    <ToolCard
      {...props}
      glyph="code-lines"
      heading={
        <FileHeading
          kind="edit"
          titleKey="kit.tool.edit"
          path={path()}
          actions={<Show when={change()}>{(diff) => <ChangeCount changes={diff()} />}</Show>}
        />
      }
    >
      <Show when={path()}>
        <div data-component="edit-body">
          <Dynamic
            component={renderDiff}
            before={{ name: path(), contents: textField(props.input, "oldString") }}
            after={{ name: path(), contents: textField(props.input, "newString") }}
          />
        </div>
      </Show>
    </ToolCard>
  )
}

function WriteTool(props: ToolViewProps) {
  const renderCode = useCodeView()
  const path = () => textField(props.input, "filePath")
  const content = () => textField(props.input, "content")
  return (
    <ToolCard
      {...props}
      glyph="code-lines"
      heading={<FileHeading kind="write" titleKey="kit.tool.write" path={path()} />}
    >
      <Show when={content()}>
        {(text) => (
          <div data-component="write-body">
            <Dynamic
              component={renderCode}
              file={{ name: path(), contents: text(), cacheKey: contentHash(text()) }}
              overflow="scroll"
            />
          </div>
        )}
      </Show>
    </ToolCard>
  )
}

function PatchFile(props: { file: PatchedFile }) {
  const i18n = useKitStrings()
  const renderDiff = useDiffView()
  const removed = () => props.file.change === "delete"
  return (
    <div data-component="patch-file">
      <div data-slot="patch-file-head">
        <span data-slot="patch-file-action" data-type={props.file.change}>
          {i18n.t(PATCH_ACTIONS[props.file.change])}
        </span>
        <span data-slot="patch-file-path">{props.file.relativePath}</span>
        <Show
          when={!removed()}
          fallback={<span data-slot="patch-removed-count">-{props.file.diffStats.deletions}</span>}
        >
          <ChangeCount changes={props.file.diffStats} />
        </Show>
      </div>
      <Show when={!removed()}>
        <div data-component="patch-file-diff">
          <Dynamic
            component={renderDiff}
            before={{ name: props.file.filePath, contents: props.file.before }}
            after={{ name: props.file.filePath, contents: props.file.after }}
          />
        </div>
      </Show>
    </div>
  )
}

function ApplyPatchTool(props: ToolViewProps) {
  const i18n = useKitStrings()
  const files = createMemo(() => metadataOf(props.metadata, "apply_patch")?.files ?? [])
  const subtitle = () => {
    const count = files().length
    return count === 0 ? "" : countLabel(i18n, "file", count)
  }
  return (
    <ToolCard {...props} glyph="code-lines" heading={{ label: i18n.t("kit.tool.name.patch"), detail: subtitle() }}>
      <Show when={files().length > 0}>
        <div data-component="patch-files">
          <For each={files()}>{(file) => <PatchFile file={file} />}</For>
        </div>
      </Show>
    </ToolCard>
  )
}

defineToolView("edit", EditTool)
defineToolView("write", WriteTool)
defineToolView("apply_patch", ApplyPatchTool)
