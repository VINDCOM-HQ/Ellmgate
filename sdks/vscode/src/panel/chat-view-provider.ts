import * as vscode from "vscode"
import { configureWebview } from "./webview-html"
import type { WebviewWatchdog } from "./webview-watchdog"

export interface ChatViewHost {
  attachWebview(webview: vscode.Webview, onDidDispose: vscode.Event<void>, surface: WebviewWatchdog.Surface): void
}

export class ChatViewProvider implements vscode.WebviewViewProvider {
  static readonly viewType = "ellmgate.chatView"

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly host: ChatViewHost,
  ) {}

  resolveWebviewView(webviewView: vscode.WebviewView): Promise<void> {
    const rendered = configureWebview(webviewView.webview, this.extensionUri)
    this.host.attachWebview(webviewView.webview, webviewView.onDidDispose, {
      visible: () => webviewView.visible,
      onVisibilityChanged: (listener) => webviewView.onDidChangeVisibility(() => listener()),
    })
    return rendered
  }
}
