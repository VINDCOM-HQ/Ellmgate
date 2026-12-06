import { fileNameOf } from "@ellmgate-ai/util/file-path"
import { type JSX, Show } from "solid-js"
import { useSessionData } from "../../../providers/session-data"
import { type KitStringKey, useKitStrings } from "../../../providers/kit-strings"
import { ToolCard } from "../tool-card"
import { Icon, type IconName } from "../../display/icon"
import { Markdown } from "../../files/markdown"
import { defineToolView, type ToolViewProps } from "./renderers"
import { parentDirOf } from "./shared"
import { scalarField, textField } from "./tool-input"

type LookupSpec = {
  readonly name: string
  readonly glyph: IconName
  readonly label: KitStringKey
  readonly target: string
  readonly detail: (props: ToolViewProps) => string
  readonly tags?: ReadonlyArray<readonly [label: string, key: string]>
  readonly trailing?: () => JSX.Element
  readonly showOutput?: boolean
  readonly after?: (props: ToolViewProps) => JSX.Element
}

function argumentList(input: Record<string, unknown>, pairs: LookupSpec["tags"]): string[] {
  return (pairs ?? []).flatMap(([label, key]) => {
    const value = scalarField(input, key)
    return value ? [`${label}=${value}`] : []
  })
}

function ToolOutput(props: { text?: string }) {
  return (
    <Show when={props.text}>
      {(text) => (
        <div data-component="call-output" data-scrollable>
          <Markdown text={text()} />
        </div>
      )}
    </Show>
  )
}

function LookupView(props: ToolViewProps & { spec: LookupSpec }) {
  const data = useSessionData()
  const i18n = useKitStrings()
  const target = () => textField(props.input, props.spec.target)
  const openTarget = () => {
    const path = target()
    return data.openFile && path ? () => data.openFile?.(path) : undefined
  }
  return (
    <>
      <ToolCard
        {...props}
        glyph={props.spec.glyph}
        heading={{
          label: i18n.t(props.spec.label),
          detail: props.spec.detail(props),
          tags: argumentList(props.input, props.spec.tags),
          trailing: props.spec.trailing?.(),
        }}
        onDetailClick={props.spec.name === "webfetch" ? undefined : openTarget()}
      >
        {props.spec.showOutput === false ? undefined : <ToolOutput text={props.output} />}
      </ToolCard>
      {props.spec.after?.(props)}
    </>
  )
}

function lookupTool(spec: LookupSpec) {
  defineToolView(spec.name, (props) => <LookupView {...props} spec={spec} />)
}

const directoryOf = (key: string) => (props: ToolViewProps) => parentDirOf(textField(props.input, key) || "/")

lookupTool({
  name: "read",
  glyph: "glasses",
  label: "kit.tool.name.read",
  target: "filePath",
  detail: (props) => {
    const path = textField(props.input, "filePath")
    return path ? fileNameOf(path) : ""
  },
  tags: [
    ["offset", "offset"],
    ["limit", "limit"],
  ],
  showOutput: false,
})

lookupTool({
  name: "list",
  glyph: "bullet-list",
  label: "kit.tool.name.list",
  target: "path",
  detail: directoryOf("path"),
})

lookupTool({
  name: "glob",
  glyph: "magnifying-glass-menu",
  label: "kit.tool.name.glob",
  target: "path",
  detail: directoryOf("path"),
  tags: [["pattern", "pattern"]],
})

lookupTool({
  name: "grep",
  glyph: "magnifying-glass-menu",
  label: "kit.tool.name.grep",
  target: "path",
  detail: directoryOf("path"),
  tags: [
    ["pattern", "pattern"],
    ["include", "include"],
  ],
})

lookupTool({
  name: "webfetch",
  glyph: "window-cursor",
  label: "kit.tool.name.webfetch",
  target: "url",
  detail: (props) => textField(props.input, "url") ?? "",
  tags: [["format", "format"]],
  trailing: () => (
    <span data-component="call-action">
      <Icon name="square-arrow-top-right" size="sm" />
    </span>
  ),
})
