import * as vscode from "vscode"
import {
  ATTACHMENT_LIMITS,
  TOO_LARGE_MESSAGE,
  UNREADABLE_MESSAGE,
  attachmentFromBytes,
  selectionName,
  textAttachment,
  type AttachmentResult,
} from "./attachment-rules"

const PICKER_FILTERS: Readonly<Record<string, string[]>> = {
  "Images, PDFs and text": ["png", "jpg", "jpeg", "gif", "webp", "pdf", "txt", "md", "json", "yaml", "yml", "csv"],
  "All files": ["*"],
}

function nameOf(uri: vscode.Uri): string {
  return uri.path.split("/").pop() ?? "attachment"
}

export async function readAttachmentUri(uri: vscode.Uri): Promise<AttachmentResult> {
  try {
    const stat = await vscode.workspace.fs.stat(uri)
    if (stat.type & vscode.FileType.Directory) return { ok: false, message: UNREADABLE_MESSAGE }
    if (stat.size > ATTACHMENT_LIMITS.fileBytes) return { ok: false, message: TOO_LARGE_MESSAGE }
    const bytes = await vscode.workspace.fs.readFile(uri)
    return attachmentFromBytes(nameOf(uri), bytes)
  } catch {
    return { ok: false, message: UNREADABLE_MESSAGE }
  }
}

export async function pickAttachmentFiles(): Promise<AttachmentResult[]> {
  const picked = await vscode.window.showOpenDialog({
    canSelectMany: true,
    canSelectFiles: true,
    canSelectFolders: false,
    openLabel: "Attach",
    title: "Attach files to the Ellmgate chat",
    filters: { ...PICKER_FILTERS },
  })
  if (!picked || picked.length === 0) return []
  return Promise.all(picked.slice(0, ATTACHMENT_LIMITS.count + 1).map(readAttachmentUri))
}

export async function droppedAttachments(uris: readonly string[]): Promise<AttachmentResult[]> {
  const parsed = uris.flatMap((raw) => {
    try {
      const uri = vscode.Uri.parse(raw, true)
      return uri.scheme === "file" || uri.scheme === "vscode-remote" ? [uri] : []
    } catch {
      return []
    }
  })
  if (parsed.length === 0) return [{ ok: false, message: UNREADABLE_MESSAGE }]
  return Promise.all(parsed.slice(0, ATTACHMENT_LIMITS.count + 1).map(readAttachmentUri))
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
