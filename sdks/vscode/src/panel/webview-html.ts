import * as vscode from "vscode"
import crypto from "crypto"

export async function configureWebview(webview: vscode.Webview, extensionUri: vscode.Uri): Promise<void> {
  webview.options = {
    enableScripts: true,
    localResourceRoots: [
      vscode.Uri.joinPath(extensionUri, "dist", "webview"),
      vscode.Uri.joinPath(extensionUri, "images"),
    ],
  }
  webview.html = await renderWebviewHtml(webview, extensionUri)
}

async function exists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri)
    return true
  } catch {
    return false
  }
}

async function renderWebviewHtml(webview: vscode.Webview, extensionUri: vscode.Uri): Promise<string> {
  const nonce = crypto.randomBytes(16).toString("base64")
  const csp = contentSecurityPolicy(webview, nonce)
  const dir = vscode.Uri.joinPath(extensionUri, "dist", "webview")
  const scriptPath = vscode.Uri.joinPath(dir, "main.js")
  if (!(await exists(scriptPath))) {
    return `<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="${csp}"></head><body style="font-family:var(--vscode-font-family);padding:16px;color:var(--vscode-foreground)">Ellmgate webview bundle not built. Run <code>node esbuild.js</code> in <code>sdks/vscode</code>.</body></html>`
  }
  const scriptUri = webview.asWebviewUri(scriptPath)
  const stylePath = vscode.Uri.joinPath(dir, "main.css")
  const styleTag = (await exists(stylePath)) ? `<link rel="stylesheet" href="${webview.asWebviewUri(stylePath)}">` : ""
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
${styleTag}
</head>
<body>
<div id="root"></div>
<script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`
}

function contentSecurityPolicy(webview: vscode.Webview, nonce: string): string {
  return [
    `default-src 'none'`,
    `img-src ${webview.cspSource} https: data:`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `font-src ${webview.cspSource} data:`,
    `script-src 'nonce-${nonce}'`,
  ].join("; ")
}
