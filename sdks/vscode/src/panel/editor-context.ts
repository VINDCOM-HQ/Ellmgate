import * as vscode from "vscode"
import type { ContextRef } from "./protocol"

export function currentSelectionRef(): ContextRef | undefined {
  const editor = vscode.window.activeTextEditor
  if (!editor) return undefined
  const folder = vscode.workspace.getWorkspaceFolder(editor.document.uri)
  const relativePath = folder ? vscode.workspace.asRelativePath(editor.document.uri, false) : editor.document.uri.fsPath
  const selection = editor.selection
  if (selection.isEmpty) return { path: relativePath }
  return {
    path: relativePath,
    startLine: selection.start.line + 1,
    endLine: selection.end.line + 1,
  }
}

export function selectionText(): string | undefined {
  const editor = vscode.window.activeTextEditor
  if (!editor || editor.selection.isEmpty) return undefined
  return editor.document.getText(editor.selection)
}

export function selectionDiagnostics(): string | undefined {
  const editor = vscode.window.activeTextEditor
  if (!editor) return undefined
  const range = editor.selection.isEmpty ? undefined : editor.selection
  const severity = (value: vscode.DiagnosticSeverity): string =>
    value === vscode.DiagnosticSeverity.Error
      ? "error"
      : value === vscode.DiagnosticSeverity.Warning
        ? "warning"
        : "info"
  const lines = vscode.languages
    .getDiagnostics(editor.document.uri)
    .filter((diagnostic) => !range || diagnostic.range.intersection(range))
    .slice(0, 20)
    .map(
      (diagnostic) => `- L${diagnostic.range.start.line + 1} ${severity(diagnostic.severity)}: ${diagnostic.message}`,
    )
  return lines.length > 0 ? lines.join("\n") : undefined
}
