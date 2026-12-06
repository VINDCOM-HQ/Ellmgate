import { fileNameOf as pathFileName } from "@ellmgate-ai/util/file-path"
import { countLabel, type KitStrings, useKitStrings } from "../../../providers/kit-strings"
import type { IconName } from "../../display/icon"
import { listField, textField } from "./tool-input"

export type ToolSummary = {
  glyph: IconName
  label: string
  detail?: string
}

type Input = Record<string, unknown>
type Summarize = (input: Input, i18n: KitStrings) => ToolSummary

function fileNameOf(input: Input, key: string): string | undefined {
  const value = textField(input, key)
  return value ? pathFileName(value) : undefined
}

function fileCount(count: number, i18n: KitStrings): string | undefined {
  if (count === 0) return undefined
  return countLabel(i18n, "file", count)
}

const summaries: Record<string, Summarize> = {
  read: (input, i18n) => ({
    glyph: "glasses",
    label: i18n.t("kit.tool.name.read"),
    detail: fileNameOf(input, "filePath"),
  }),
  list: (input, i18n) => ({
    glyph: "bullet-list",
    label: i18n.t("kit.tool.name.list"),
    detail: fileNameOf(input, "path"),
  }),
  glob: (input, i18n) => ({
    glyph: "magnifying-glass-menu",
    label: i18n.t("kit.tool.name.glob"),
    detail: textField(input, "pattern"),
  }),
  grep: (input, i18n) => ({
    glyph: "magnifying-glass-menu",
    label: i18n.t("kit.tool.name.grep"),
    detail: textField(input, "pattern"),
  }),
  webfetch: (input, i18n) => ({
    glyph: "window-cursor",
    label: i18n.t("kit.tool.name.webfetch"),
    detail: textField(input, "url"),
  }),
  task: (input, i18n) => ({
    glyph: "task",
    label: i18n.t("kit.tool.name.agent", { type: textField(input, "subagent_type") || "task" }),
    detail: textField(input, "description"),
  }),
  bash: (input, i18n) => ({
    glyph: "console",
    label: i18n.t("kit.tool.name.shell"),
    detail: textField(input, "description"),
  }),
  edit: (input, i18n) => ({
    glyph: "code-lines",
    label: i18n.t("kit.tool.edit"),
    detail: fileNameOf(input, "filePath"),
  }),
  write: (input, i18n) => ({
    glyph: "code-lines",
    label: i18n.t("kit.tool.write"),
    detail: fileNameOf(input, "filePath"),
  }),
  apply_patch: (input, i18n) => ({
    glyph: "code-lines",
    label: i18n.t("kit.tool.name.patch"),
    detail: fileCount(listField(input, "files")?.length ?? 0, i18n),
  }),
  todowrite: (_, i18n) => ({ glyph: "checklist", label: i18n.t("kit.tool.name.todos") }),
  todoread: (_, i18n) => ({ glyph: "checklist", label: i18n.t("kit.tool.name.todosRead") }),
  question: (_, i18n) => ({ glyph: "bubble-5", label: i18n.t("kit.tool.name.questions") }),
}

export function summarizeTool(tool: string, input: Input, i18n: KitStrings): ToolSummary {
  return summaries[tool]?.(input, i18n) ?? { glyph: "mcp", label: tool }
}

export function toolSummaryFor(tool: string, input: Input = {}): ToolSummary {
  return summarizeTool(tool, input, useKitStrings())
}
