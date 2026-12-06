import * as vscode from "vscode"
import { fileMention, spanOf } from "./file-mention"

export function activeFileMention(): string | undefined {
  const editor = vscode.window.activeTextEditor
  if (!editor) return undefined
  const uri = editor.document.uri
  if (!vscode.workspace.getWorkspaceFolder(uri)) return undefined
  return fileMention(vscode.workspace.asRelativePath(uri), spanOf(editor.selection))
}
