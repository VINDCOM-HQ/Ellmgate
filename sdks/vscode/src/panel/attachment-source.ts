import * as vscode from "vscode"
import { acceptsModelFile, modelFileInput, type ModelFileInput } from "@ellmgate-ai/sdk/model-file-input"
import {
  ATTACHMENT_LIMITS,
  MODEL_ATTACHMENT_MESSAGE,
  mediaTypeFor,
  TOO_LARGE_MESSAGE,
  UNREADABLE_MESSAGE,
  attachmentFromBytes,
  selectionName,
  textAttachment,
  type AttachmentResult,
} from "./attachment-rules"

function pickerFilters(input?: ModelFileInput): Record<string, string[]> {
  const text = ["txt", "md", "json", "yaml", "yml", "csv", "xml", "toml"]
  const images = input?.image ? ["png", "jpg", "jpeg", "gif", "webp"] : []
  const pdf = input?.pdf ? ["pdf"] : []
  const label = images.length || pdf.length ? "Supported files" : "Text files"
  return { [label]: [...text, ...images, ...pdf], "All files": ["*"] }
}

function nameOf(uri: vscode.Uri): string {
  return uri.path.split("/").pop() ?? "attachment"
}

export async function readAttachmentUri(uri: vscode.Uri, input?: ModelFileInput): Promise<AttachmentResult> {
  const fileName = nameOf(uri)
  const type = mediaTypeFor(fileName)
  if (input && type && !acceptsModelFile(type, input)) return { ok: false, message: MODEL_ATTACHMENT_MESSAGE }
  try {
    const stat = await vscode.workspace.fs.stat(uri)
    if (stat.type & vscode.FileType.Directory) return { ok: false, message: UNREADABLE_MESSAGE }
    if (stat.size > ATTACHMENT_LIMITS.fileBytes) return { ok: false, message: TOO_LARGE_MESSAGE }
    const bytes = await vscode.workspace.fs.readFile(uri)
    return attachmentFromBytes(fileName, bytes)
  } catch {
    return { ok: false, message: UNREADABLE_MESSAGE }
  }
}

export async function pickAttachmentFiles(input = modelFileInput()): Promise<AttachmentResult[]> {
  const picked = await vscode.window.showOpenDialog({
    canSelectMany: true,
    canSelectFiles: true,
    canSelectFolders: false,
    openLabel: "Attach",
    title: "Attach files to the Ellmgate chat",
    filters: pickerFilters(input),
  })
  if (!picked || picked.length === 0) return []
  return Promise.all(picked.slice(0, ATTACHMENT_LIMITS.count + 1).map((uri) => readAttachmentUri(uri, input)))
}

export async function droppedAttachments(uris: readonly string[], input = modelFileInput()): Promise<AttachmentResult[]> {
  const parsed = uris.flatMap((raw) => {
    try {
      const uri = vscode.Uri.parse(raw, true)
      return uri.scheme === "file" || uri.scheme === "vscode-remote" ? [uri] : []
    } catch {
      return []
    }
  })
  if (parsed.length === 0) return [{ ok: false, message: UNREADABLE_MESSAGE }]
  return Promise.all(parsed.slice(0, ATTACHMENT_LIMITS.count + 1).map((uri) => readAttachmentUri(uri, input)))
}

export function currentFileAttachment(): AttachmentResult | undefined {
  const editor = vscode.window.activeTextEditor
  if (!editor) return undefined
  return textAttachment(nameOf(editor.document.uri), editor.document.getText())
}

export function selectionAttachment(): AttachmentResult | undefined {
  const editor = vscode.window.activeTextEditor
  if (!editor || editor.selection.isEmpty) return undefined
  const { start, end } = editor.selection
  const name = selectionName(nameOf(editor.document.uri), start.line + 1, end.line + 1)
  return textAttachment(name, editor.document.getText(editor.selection))
}
