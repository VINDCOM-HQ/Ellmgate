import * as vscode from "vscode"
import { configureWebview } from "./webview-html"

export interface ChatViewHost {
  attachWebview(webview: vscode.Webview, onDidDispose: vscode.Event<void>): void
}

export class ChatViewProvider implements vscode.WebviewViewProvider {
  static readonly viewType = "ellmgate.chatView"

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly host: ChatViewHost,
  ) {}

  resolveWebviewView(webviewView: vscode.WebviewView): Promise<void> {
    const rendered = configureWebview(webviewView.webview, this.extensionUri)
    this.host.attachWebview(webviewView.webview, webviewView.onDidDispose)
    return rendered
  }
}
